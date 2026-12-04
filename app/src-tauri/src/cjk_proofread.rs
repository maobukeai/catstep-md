//! CJK proofread (v2.5 F6) — flag common Chinese typography mistakes
//! and propose fixes.
//!
//! Detection is **regex-/char-based, not LLM-based** by design: zero
//! network, zero per-char cost, deterministic, and works on traditional
//! and simplified Han identically (via `char::is_*` + explicit Unicode
//! ranges).
//!
//! We deliberately use a hand-rolled scanner instead of `regex` with
//! `\p{Han}` — `regex-lite` (already a project dep) does NOT support
//! Unicode classes, and pulling in the full `regex` crate (~1 MB
//! release) just for `\p{Han}` is a poor tradeoff when char-by-char
//! iteration is faster anyway. See the comment in `workspace_index.rs`.
//!
//! Output is a flat `Vec<Issue>` with byte/line/col positions in the
//! source text. The frontend uses these to:
//!   1. Render a list of issues grouped by severity / category.
//!   2. Jump the editor to the position when the user clicks a row.
//!   3. Apply replacements one-at-a-time or in a batch.
//!
//! ## Severity tiers
//!
//! - **High** — clear errors. Half-width punctuation in CJK context,
//!   doubled `的的`/`了了`/`是是` (rare exceptions allowed in casual
//!   text but flagged as low — see `repeat_chars`), Latin quotes
//!   wrapping Han.
//! - **Medium** — probable errors. `的/地/得` misuse against a tiny
//!   adverb dictionary; cannot be 100% certain without a parser.
//! - **Low** — style suggestions. CJK↔Latin/digit spacing, digit↔unit
//!   spacing, doubled CJK chars (could be intentional emphasis).
//!
//! ## Adding more rules
//!
//! Each detector is a free function that pushes `Issue` records onto
//! the shared `out` vec. Adding a new category:
//!   1. Add a `detect_xxx(&str, &mut Vec<Issue>)` function.
//!   2. Call it from `cjk_proofread`.
//!   3. Add a unit test.
//!   4. Add the category constant to the `category` doc list.

use serde::Serialize;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/// One detected proofread issue.
///
/// Positions are **0-indexed byte offsets** within the source string
/// (matching CodeMirror's coordinate system). `line` is 1-indexed for
/// human display.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Issue {
    /// 1-indexed line number for UI display.
    pub line: u32,
    /// Byte offset of the issue's first byte from the start of the doc.
    pub col_start: u32,
    /// Byte offset one past the last byte (exclusive).
    pub col_end: u32,
    /// `"high" | "medium" | "low"`.
    pub severity: String,
    /// `"punct_halfwidth" | "de_misuse" | "latin_quotes"
    ///  | "cjk_latin_space" | "repeat" | "digit_unit_space"`.
    pub category: String,
    /// The original text spanning `[col_start, col_end)`.
    pub original: String,
    /// Suggested replacement text.
    pub suggestion: String,
    /// Short human-readable explanation.
    pub explanation: String,
}

// ---------------------------------------------------------------------------
// Tauri command
// ---------------------------------------------------------------------------

/// Run all proofread detectors on `text` and return the flagged issues.
///
/// Returns `Vec<Issue>` rather than a `Result` because detection is
/// infallible — we either find issues or we don't. Empty input yields
/// an empty vec; pure-ASCII text likewise (zero CJK = nothing to
/// proofread).
#[tauri::command]
pub async fn cjk_proofread(text: String) -> Vec<Issue> {
    tauri::async_runtime::spawn_blocking(move || proofread(&text))
        .await
        .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Core
// ---------------------------------------------------------------------------

pub fn proofread(text: &str) -> Vec<Issue> {
    if text.is_empty() {
        return Vec::new();
    }

    let mut out: Vec<Issue> = Vec::new();
    let line_idx = LineIndex::new(text);
    let skip = SkipTable::build(text);

    detect_halfwidth_punct(text, &line_idx, &skip, &mut out);
    detect_latin_quotes(text, &line_idx, &skip, &mut out);
    detect_de_misuse(text, &line_idx, &skip, &mut out);
    detect_repeat_chars(text, &line_idx, &skip, &mut out);
    detect_cjk_latin_space(text, &line_idx, &skip, &mut out);
    detect_digit_unit_space(text, &line_idx, &skip, &mut out);

    // Stable sort by start position so the frontend gets issues
    // in document order regardless of detector order.
    out.sort_by_key(|i| (i.col_start, i.col_end));
    out
}

// ---------------------------------------------------------------------------
// O(N) Markdown syntax exemption scanner
// ---------------------------------------------------------------------------

/// Merged, non-overlapping, sorted byte-offset intervals `[start, end)` that
/// should be skipped by proofread detectors:
/// - Leading YAML frontmatter (`--- ... ---`)
/// - Fenced code blocks (```` ``` ```` / `~~~`)
/// - Inline code spans (`` `...` ``)
/// - Markdown link/image targets (`](...)`), reference link definitions,
///   autolinks (`<https://...>` / `<mailto:...>`), and bare URLs
/// - LaTeX display (`$$...$$`) and inline (`$...$`) math
struct SkipTable {
    ranges: Vec<(usize, usize)>,
}

impl SkipTable {
    /// Invoke `f(byte_offset, slice)` for each contiguous non-skipped segment
    /// of `text`. Completely skips over exempted intervals in O(1) per interval,
    /// and naturally resets detector state across boundaries.
    fn for_each_active_slice<'a>(&self, text: &'a str, mut f: impl FnMut(usize, &'a str)) {
        let mut cursor = 0usize;
        for &(start, end) in &self.ranges {
            if start > cursor {
                f(cursor, &text[cursor..start]);
            }
            if end > cursor {
                cursor = end;
            }
        }
        if cursor < text.len() {
            f(cursor, &text[cursor..]);
        }
    }

    #[inline]
    fn push_range(ranges: &mut Vec<(usize, usize)>, start: usize, end: usize) {
        if start >= end {
            return;
        }
        if let Some(last) = ranges.last_mut() {
            if start <= last.1 {
                if end > last.1 {
                    last.1 = end;
                }
                return;
            }
        }
        ranges.push((start, end));
    }

    fn build(text: &str) -> Self {
        let bytes = text.as_bytes();
        let len = bytes.len();
        let mut ranges: Vec<(usize, usize)> = Vec::new();

        // Split lines lazily via byte offsets (O(N), zero allocation).
        let mut pos = 0usize;

        // 1. Leading YAML frontmatter (`---` ... `---` or `...`).
        if let Some((first_end, next_pos)) = next_line_bounds(bytes, 0) {
            let first_trimmed = trim_cr(&bytes[0..first_end]);
            if is_yaml_open_delim(first_trimmed) {
                let mut scan = next_pos;
                while scan < len {
                    let Some((le, np)) = next_line_bounds(bytes, scan) else {
                        break;
                    };
                    let trimmed = trim_cr(&bytes[scan..le]);
                    if is_yaml_close_delim(trimmed) {
                        Self::push_range(&mut ranges, 0, np);
                        pos = np;
                        break;
                    }
                    scan = np;
                }
            }
        }

        let mut fence_char: u8 = 0;
        let mut fence_len: usize = 0;
        let mut fence_start: usize = 0;
        let mut in_math_block = false;
        let mut math_block_start: usize = 0;

        while pos < len {
            let Some((line_end, next_pos)) = next_line_bounds(bytes, pos) else {
                break;
            };
            let line = trim_cr(&bytes[pos..line_end]);

            // 2. Inside fenced code block
            if fence_char != 0 {
                if is_fence_close(line, fence_char, fence_len) {
                    Self::push_range(&mut ranges, fence_start, next_pos);
                    fence_char = 0;
                    fence_len = 0;
                }
                pos = next_pos;
                continue;
            }

            // 3. Inside multiline $$ math block
            if in_math_block {
                if is_math_block_close(line) {
                    Self::push_range(&mut ranges, math_block_start, next_pos);
                    in_math_block = false;
                }
                pos = next_pos;
                continue;
            }

            // Detect opening fenced code block (``` or ~~~)
            if let Some((fc, fl)) = detect_fence_open(line) {
                fence_char = fc;
                fence_len = fl;
                fence_start = pos;
                pos = next_pos;
                continue;
            }

            // Detect opening multiline $$ math block
            if let Some(after_dd) = starts_with_double_dollar(line) {
                if find_closing_double_dollar(line, after_dd).is_none() {
                    in_math_block = true;
                    math_block_start = pos;
                    pos = next_pos;
                    continue;
                }
            }

            // 4. Markdown reference link definitions: `[id]: https://...`
            if is_ref_link_def(line) {
                Self::push_range(&mut ranges, pos, next_pos);
                pos = next_pos;
                continue;
            }

            // 5. Inline syntax exemptions within this line
            scan_inline_skips(text, pos, pos + line.len(), &mut ranges);
            pos = next_pos;
        }

        // Unclosed fenced block or math block extends to EOF.
        if fence_char != 0 {
            Self::push_range(&mut ranges, fence_start, len);
        }
        if in_math_block {
            Self::push_range(&mut ranges, math_block_start, len);
        }

        Self { ranges }
    }
}

#[inline]
fn next_line_bounds(bytes: &[u8], start: usize) -> Option<(usize, usize)> {
    if start >= bytes.len() {
        return None;
    }
    let mut i = start;
    while i < bytes.len() && bytes[i] != b'\n' {
        i += 1;
    }
    let next = if i < bytes.len() { i + 1 } else { i };
    Some((i, next))
}

#[inline]
fn trim_cr(line: &[u8]) -> &[u8] {
    if let Some((&b'\r', rest)) = line.split_last() {
        rest
    } else {
        line
    }
}

fn is_yaml_open_delim(line: &[u8]) -> bool {
    line.starts_with(b"---") && line[3..].iter().all(|&b| b == b' ' || b == b'\t')
}

fn is_yaml_close_delim(line: &[u8]) -> bool {
    (line.starts_with(b"---") || line.starts_with(b"..."))
        && line[3..].iter().all(|&b| b == b' ' || b == b'\t')
}

fn detect_fence_open(line: &[u8]) -> Option<(u8, usize)> {
    let mut i = 0usize;
    while i < line.len() && i < 3 && (line[i] == b' ' || line[i] == b'\t') {
        i += 1;
    }
    if i >= line.len() {
        return None;
    }
    let ch = line[i];
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let start = i;
    while i < line.len() && line[i] == ch {
        i += 1;
    }
    let count = i - start;
    if count < 3 {
        return None;
    }
    // Backtick info strings cannot contain backticks (CommonMark spec).
    if ch == b'`' && line[i..].contains(&b'`') {
        return None;
    }
    Some((ch, count))
}

fn is_fence_close(line: &[u8], fence_char: u8, min_len: usize) -> bool {
    let mut i = 0usize;
    while i < line.len() && i < 3 && (line[i] == b' ' || line[i] == b'\t') {
        i += 1;
    }
    let start = i;
    while i < line.len() && line[i] == fence_char {
        i += 1;
    }
    if i - start < min_len {
        return false;
    }
    line[i..].iter().all(|&b| b == b' ' || b == b'\t')
}

fn starts_with_double_dollar(line: &[u8]) -> Option<usize> {
    let mut i = 0usize;
    while i < line.len() && (line[i] == b' ' || line[i] == b'\t') {
        i += 1;
    }
    if i + 1 < line.len() && line[i] == b'$' && line[i + 1] == b'$' {
        Some(i + 2)
    } else {
        None
    }
}

fn is_math_block_close(line: &[u8]) -> bool {
    let mut end = line.len();
    while end > 0 && (line[end - 1] == b' ' || line[end - 1] == b'\t') {
        end -= 1;
    }
    if end < 2 || line[end - 1] != b'$' || line[end - 2] != b'$' {
        return false;
    }
    // Ensure not escaped by an odd number of backslashes.
    let mut bs = 0usize;
    let mut k = end - 2;
    while k > 0 && line[k - 1] == b'\\' {
        bs += 1;
        k -= 1;
    }
    bs.is_multiple_of(2)
}

fn is_ref_link_def(line: &[u8]) -> bool {
    let mut i = 0usize;
    while i < line.len() && i < 3 && (line[i] == b' ' || line[i] == b'\t') {
        i += 1;
    }
    if i >= line.len() || line[i] != b'[' {
        return false;
    }
    i += 1;
    let label_start = i;
    while i < line.len() && line[i] != b']' {
        i += 1;
    }
    if i == label_start || i + 1 >= line.len() || line[i + 1] != b':' {
        return false;
    }
    i += 2;
    while i < line.len() && (line[i] == b' ' || line[i] == b'\t') {
        i += 1;
    }
    i < line.len()
}

fn find_closing_backticks(bytes: &[u8], start: usize, end: usize, tick_count: usize) -> Option<usize> {
    let mut j = start;
    while j < end {
        if bytes[j] == b'`' {
            let run_start = j;
            while j < end && bytes[j] == b'`' {
                j += 1;
            }
            if j - run_start == tick_count {
                return Some(j);
            }
        } else {
            j += 1;
        }
    }
    None
}

fn find_closing_double_dollar(line: &[u8], start: usize) -> Option<usize> {
    let mut j = start;
    while j + 1 < line.len() {
        if line[j] == b'\\' {
            j += 2;
            continue;
        }
        if line[j] == b'$' && line[j + 1] == b'$' {
            return Some(j + 2);
        }
        j += 1;
    }
    None
}

fn find_closing_inline_math(bytes: &[u8], start: usize, end: usize) -> Option<usize> {
    if start >= end || bytes[start].is_ascii_whitespace() {
        return None;
    }
    let mut j = start;
    while j < end {
        if bytes[j] == b'\\' {
            j += 2;
            continue;
        }
        if bytes[j] == b'$' {
            if j > start && !bytes[j - 1].is_ascii_whitespace() {
                return Some(j + 1);
            }
            return None;
        }
        j += 1;
    }
    None
}

fn find_closing_paren(bytes: &[u8], open_paren: usize, end: usize) -> Option<usize> {
    let mut depth = 0usize;
    let mut k = open_paren;
    while k < end {
        if bytes[k] == b'\\' && k + 1 < end {
            k += 2;
            continue;
        }
        match bytes[k] {
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(k + 1);
                }
            }
            _ => {}
        }
        k += 1;
    }
    None
}

fn match_autolink_or_tag(bytes: &[u8], start: usize, end: usize) -> Option<usize> {
    let slice = &bytes[start..end];
    if slice.starts_with(b"<http://")
        || slice.starts_with(b"<https://")
        || slice.starts_with(b"<mailto:")
        || slice.starts_with(b"<ftp://")
    {
        let mut j = start + 1;
        while j < end && bytes[j] != b'>' && !bytes[j].is_ascii_whitespace() {
            j += 1;
        }
        if j < end && bytes[j] == b'>' {
            return Some(j + 1);
        }
    }
    None
}

fn match_bare_url(text: &str, start: usize, end: usize) -> Option<usize> {
    let slice = &text[start..end];
    if !(slice.starts_with("https://")
        || slice.starts_with("http://")
        || slice.starts_with("ftp://")
        || slice.starts_with("mailto:"))
    {
        return None;
    }
    let mut url_end = start;
    let mut open_p = 0usize;
    let mut close_p = 0usize;
    for (rel, c) in slice.char_indices() {
        let cp = c as u32;
        if c.is_whitespace()
            || matches!(c, '<' | '>' | '"' | '\'' | '[' | ']' | '{' | '}')
            || (0x3000..=0x303F).contains(&cp)
            || (0xFF00..=0xFFEF).contains(&cp)
        {
            break;
        }
        if c == '(' {
            open_p += 1;
        } else if c == ')' {
            close_p += 1;
        }
        url_end = start + rel + c.len_utf8();
    }
    while close_p > open_p && url_end > start && text.as_bytes()[url_end - 1] == b')' {
        url_end -= 1;
        close_p -= 1;
    }
    if url_end > start {
        Some(url_end)
    } else {
        None
    }
}

fn scan_inline_skips(
    text: &str,
    line_start: usize,
    line_end: usize,
    ranges: &mut Vec<(usize, usize)>,
) {
    let bytes = text.as_bytes();
    let mut i = line_start;
    // Per-line failure memoization guarantees strict O(N) even with
    // pathological unclosed delimiters.
    let mut failed_tick_mask: u32 = 0;
    let mut failed_double_dollar = false;
    let mut failed_single_dollar = false;
    let mut failed_link_paren = false;

    while i < line_end {
        match bytes[i] {
            b'\\' => {
                // Skip escaped ASCII punctuation (e.g. `\"`, `\$`, `` \` ``)
                if i + 1 < line_end && bytes[i + 1].is_ascii_punctuation() {
                    SkipTable::push_range(ranges, i, i + 2);
                    i += 2;
                    continue;
                }
                i += 1;
            }
            b'`' => {
                let tick_start = i;
                while i < line_end && bytes[i] == b'`' {
                    i += 1;
                }
                let tick_count = i - tick_start;
                let mask = if tick_count < 32 { 1u32 << tick_count } else { 0 };
                if mask == 0 || (failed_tick_mask & mask) == 0 {
                    if let Some(close_end) = find_closing_backticks(bytes, i, line_end, tick_count) {
                        SkipTable::push_range(ranges, tick_start, close_end);
                        i = close_end;
                        continue;
                    } else if mask != 0 {
                        failed_tick_mask |= mask;
                    }
                }
            }
            b'$' => {
                if i + 1 < line_end && bytes[i + 1] == b'$' {
                    if !failed_double_dollar {
                        if let Some(rel_end) =
                            find_closing_double_dollar(&bytes[line_start..line_end], i + 2 - line_start)
                        {
                            let abs_end = line_start + rel_end;
                            SkipTable::push_range(ranges, i, abs_end);
                            i = abs_end;
                            continue;
                        } else {
                            failed_double_dollar = true;
                        }
                    }
                    i += 2;
                    continue;
                }
                if !failed_single_dollar {
                    if let Some(close_end) = find_closing_inline_math(bytes, i + 1, line_end) {
                        SkipTable::push_range(ranges, i, close_end);
                        i = close_end;
                        continue;
                    } else {
                        failed_single_dollar = true;
                    }
                }
                i += 1;
            }
            b']' if i + 1 < line_end && bytes[i + 1] == b'(' => {
                if !failed_link_paren {
                    if let Some(close_end) = find_closing_paren(bytes, i + 1, line_end) {
                        // Skip the entire `](url)` target; keep `[label]` proofreadable.
                        SkipTable::push_range(ranges, i, close_end);
                        i = close_end;
                        continue;
                    } else {
                        failed_link_paren = true;
                    }
                }
                i += 2;
            }
            b'<' => {
                if let Some(close_end) = match_autolink_or_tag(bytes, i, line_end) {
                    SkipTable::push_range(ranges, i, close_end);
                    i = close_end;
                    continue;
                }
                i += 1;
            }
            b'h' | b'f' | b'm' => {
                if let Some(url_end) = match_bare_url(text, i, line_end) {
                    SkipTable::push_range(ranges, i, url_end);
                    i = url_end;
                    continue;
                }
                i += 1;
            }
            _ => {
                i += 1;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Pre-computed map of byte-offset → 1-indexed line number, used to
/// avoid O(n) linear scan per issue. Built once per `proofread` call.
struct LineIndex {
    /// `line_starts[i]` = byte offset of the start of line `i+1`.
    line_starts: Vec<usize>,
}

impl LineIndex {
    fn new(text: &str) -> Self {
        let mut starts = vec![0usize];
        for (i, b) in text.bytes().enumerate() {
            if b == b'\n' {
                starts.push(i + 1);
            }
        }
        Self { line_starts: starts }
    }

    /// 1-indexed line for the given byte offset.
    fn line_of(&self, byte: usize) -> u32 {
        // binary search for the largest line_start <= byte
        match self.line_starts.binary_search(&byte) {
            Ok(idx) => (idx + 1) as u32,
            Err(idx) => idx as u32, // idx is the insert point; line is idx (1-indexed because line_starts[0]=0)
        }
    }
}

/// True for CJK Unified Ideographs (Han) covering both simplified and
/// traditional. Range pulled from the Unicode standard:
///   U+3400..U+4DBF   CJK Unified Ideographs Extension A
///   U+4E00..U+9FFF   CJK Unified Ideographs
///   U+20000..U+2A6DF Extension B
///   U+2A700..U+2B73F Extension C
///   U+2B740..U+2B81F Extension D
///   U+2B820..U+2CEAF Extension E
///   U+F900..U+FAFF   CJK Compatibility Ideographs
fn is_han(c: char) -> bool {
    let cp = c as u32;
    (0x3400..=0x4DBF).contains(&cp)
        || (0x4E00..=0x9FFF).contains(&cp)
        || (0xF900..=0xFAFF).contains(&cp)
        || (0x20000..=0x2A6DF).contains(&cp)
        || (0x2A700..=0x2B73F).contains(&cp)
        || (0x2B740..=0x2B81F).contains(&cp)
        || (0x2B820..=0x2CEAF).contains(&cp)
}

/// Map a half-width ASCII punctuation char to its full-width CJK
/// equivalent. Returns `None` for anything we don't auto-correct
/// (deliberately omits `()` and `[]` — those are widely used
/// half-width inside Chinese tech writing).
fn halfwidth_to_fullwidth(c: char) -> Option<char> {
    match c {
        ',' => Some('，'),
        '.' => Some('。'),
        '?' => Some('？'),
        '!' => Some('！'),
        ':' => Some('：'),
        ';' => Some('；'),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Detectors
// ---------------------------------------------------------------------------

/// **Half-width punctuation in CJK context.** Scan for `[Han][,.?!:;]`
/// and flag the punctuation byte. Severity: high.
///
/// We require the *immediately preceding* char to be Han — this
/// avoids false positives inside English-only sentences that happen
/// to live in a mixed-language doc.
fn detect_halfwidth_punct(text: &str, idx: &LineIndex, skip: &SkipTable, out: &mut Vec<Issue>) {
    skip.for_each_active_slice(text, |base_off, seg| {
        let mut prev: Option<char> = None;
        for (rel_off, c) in seg.char_indices() {
            if let Some(replacement) = halfwidth_to_fullwidth(c) {
                if let Some(p) = prev {
                    if is_han(p) {
                        let byte_off = base_off + rel_off;
                        let len = c.len_utf8();
                        out.push(Issue {
                            line: idx.line_of(byte_off),
                            col_start: byte_off as u32,
                            col_end: (byte_off + len) as u32,
                            severity: "high".into(),
                            category: "punct_halfwidth".into(),
                            original: c.to_string(),
                            suggestion: replacement.to_string(),
                            explanation: format!(
                                "汉字之后应使用全角标点 {} 而非半角 {}",
                                replacement, c
                            ),
                        });
                    }
                }
            }
            prev = Some(c);
        }
    });
}

/// **Latin quotes around Han.** `"汉字"` → `"汉字"`; `'汉字'` → `'汉字'`.
/// Match a straight `"` or `'`, look forward for at least one Han
/// char, then a matching close quote. Severity: high.
fn detect_latin_quotes(text: &str, idx: &LineIndex, skip: &SkipTable, out: &mut Vec<Issue>) {
    skip.for_each_active_slice(text, |base_off, seg| {
        detect_quote_pair(seg, base_off, idx, '"', '“', '”', out);
        detect_quote_pair(seg, base_off, idx, '\'', '‘', '’', out);
    });
}

fn detect_quote_pair(
    seg: &str,
    base_off: usize,
    idx: &LineIndex,
    quote: char,
    open: char,
    close: char,
    out: &mut Vec<Issue>,
) {
    let bytes = seg.as_bytes();
    let q_byte = quote as u8;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] != q_byte {
            i += 1;
            continue;
        }
        // Find the matching close quote on the same line.
        let mut j = i + 1;
        while j < bytes.len() && bytes[j] != b'\n' && bytes[j] != q_byte {
            j += 1;
        }
        if j >= bytes.len() || bytes[j] != q_byte {
            // Unclosed quote on this line: advance to newline/end in O(1) amortized.
            i = j;
            continue;
        }
        // Now `seg[i..=j]` is `"…"`. Scan inner content for any Han.
        let inner = &seg[i + 1..j];
        if inner.is_empty() {
            i = j + 1;
            continue;
        }
        let saw_han = inner.chars().any(is_han);
        if saw_han {
            let abs_start = base_off + i;
            let abs_end = base_off + j + 1;
            let original = &seg[i..=j];
            let suggestion = format!("{}{}{}", open, inner, close);
            out.push(Issue {
                line: idx.line_of(abs_start),
                col_start: abs_start as u32,
                col_end: abs_end as u32,
                severity: "high".into(),
                category: "latin_quotes".into(),
                original: original.to_string(),
                suggestion,
                explanation: format!("中文文本应使用全角引号 {}…{}", open, close),
            });
        }
        i = j + 1;
    }
}

/// **的/地/得 misuse — the medium-severity bucket.**
///
/// Real `的/地/得` disambiguation needs a Chinese parser. We use a
/// **conservative dictionary** of well-known adverb stems that are
/// almost always followed by `地` (not `的`) when modifying a verb.
/// False-negatives (missing genuine misuse) are preferred over
/// false-positives (annoying writers with bad flags).
///
/// Pattern: `<adverb-stem>的<Han>` → suggest `<stem>地<Han>`.
/// We only fire when the next char is also Han (i.e. modifying a verb
/// like `精彩` not a noun phrase that could legitimately take `的`).
fn detect_de_misuse(text: &str, idx: &LineIndex, skip: &SkipTable, out: &mut Vec<Issue>) {
    // ~30 high-confidence 2-char adverb stems (each 6 UTF-8 bytes).
    // Picked for high precision — these words rarely take `的` correctly.
    const ADVERB_STEMS: &[&str] = &[
        "非常", "突然", "仔细", "认真", "慢慢", "渐渐", "悄悄", "默默",
        "轻轻", "重重", "深深", "静静", "缓缓", "匆匆", "急急", "渐次",
        "迅速", "迅猛", "猛烈", "剧烈", "热烈", "强烈", "顺利", "完美",
        "高兴", "愉快", "愤怒", "兴奋", "激动", "勇敢", "亲切",
    ];
    let de_len = '的'.len_utf8();

    skip.for_each_active_slice(text, |base_off, seg| {
        for (rel_de, _) in seg.match_indices('的') {
            if rel_de < 6 || !seg.is_char_boundary(rel_de - 6) {
                continue;
            }
            let stem = &seg[rel_de - 6..rel_de];
            if !ADVERB_STEMS.contains(&stem) {
                continue;
            }
            let rel_end = rel_de + de_len;
            if let Some(next_char) = seg[rel_end..].chars().next() {
                if is_han(next_char) {
                    let de_start = base_off + rel_de;
                    let de_end = base_off + rel_end;
                    out.push(Issue {
                        line: idx.line_of(de_start),
                        col_start: de_start as u32,
                        col_end: de_end as u32,
                        severity: "medium".into(),
                        category: "de_misuse".into(),
                        original: "的".into(),
                        suggestion: "地".into(),
                        explanation: format!(
                            "副词 “{}” 修饰动词时应用 “地” 而非 “的”",
                            stem
                        ),
                    });
                }
            }
        }
    });
}

/// **Repeated CJK chars** — `的的` `了了` `是是` `啊啊`. Flag any run
/// of length >= 2 of the same char from a small "function word" set
/// where doubling is almost always a typo.
///
/// Severity: low. (Casual writing legitimately uses `的的的的的` or
/// `啊啊啊啊` for emphasis on social media — we don't want to be the
/// fun police.)
fn detect_repeat_chars(text: &str, idx: &LineIndex, skip: &SkipTable, out: &mut Vec<Issue>) {
    const REPEAT_CANDIDATES: &[char] = &['的', '了', '是', '在', '和', '与', '及'];

    skip.for_each_active_slice(text, |base_off, seg| {
        let mut run_char: Option<char> = None;
        let mut run_start = 0usize;
        let mut run_end = 0usize;
        let mut run_count = 0usize;

        let flush = |run_char: Option<char>,
                     run_start: usize,
                     run_end: usize,
                     run_count: usize,
                     out: &mut Vec<Issue>| {
            if run_count >= 2 {
                if let Some(c) = run_char {
                    let abs_start = base_off + run_start;
                    let abs_end = base_off + run_end;
                    out.push(Issue {
                        line: idx.line_of(abs_start),
                        col_start: abs_start as u32,
                        col_end: abs_end as u32,
                        severity: "low".into(),
                        category: "repeat".into(),
                        original: seg[run_start..run_end].to_string(),
                        suggestion: c.to_string(),
                        explanation: format!("疑似重复的 “{}”，请确认是否为笔误", c),
                    });
                }
            }
        };

        for (rel_off, c) in seg.char_indices() {
            if REPEAT_CANDIDATES.contains(&c) {
                if run_char == Some(c) {
                    run_end = rel_off + c.len_utf8();
                    run_count += 1;
                } else {
                    flush(run_char, run_start, run_end, run_count, out);
                    run_char = Some(c);
                    run_start = rel_off;
                    run_end = rel_off + c.len_utf8();
                    run_count = 1;
                }
            } else if run_char.is_some() {
                flush(run_char, run_start, run_end, run_count, out);
                run_char = None;
                run_count = 0;
            }
        }
        flush(run_char, run_start, run_end, run_count, out);
    });
}

/// **CJK ↔ Latin/digit spacing.** Per modern CJK typography (Pangu),
/// a thin space (U+202F) belongs between Han and ASCII letter/digit.
///
/// We flag the *boundary* (zero-width) and suggest inserting U+202F.
/// We model this as an Issue whose `col_start == col_end` is **not**
/// allowed (the frontend would not know what to highlight) — instead
/// we span the two boundary chars and the suggestion is the same two
/// chars with the thin space inserted between them.
///
/// Severity: low.
fn detect_cjk_latin_space(text: &str, idx: &LineIndex, skip: &SkipTable, out: &mut Vec<Issue>) {
    skip.for_each_active_slice(text, |base_off, seg| {
        let mut prev: Option<(usize, char)> = None;
        for (rel_off, c) in seg.char_indices() {
            if let Some((p_rel, p)) = prev {
                let han_then_latin = is_han(p) && is_latin_or_digit(c);
                let latin_then_han = is_latin_or_digit(p) && is_han(c);
                if han_then_latin || latin_then_han {
                    let abs_start = base_off + p_rel;
                    let abs_end = base_off + rel_off + c.len_utf8();
                    let original = &seg[p_rel..rel_off + c.len_utf8()];
                    // U+202F NARROW NO-BREAK SPACE
                    let suggestion = format!("{}\u{202F}{}", p, c);
                    out.push(Issue {
                        line: idx.line_of(abs_start),
                        col_start: abs_start as u32,
                        col_end: abs_end as u32,
                        severity: "low".into(),
                        category: "cjk_latin_space".into(),
                        original: original.to_string(),
                        suggestion,
                        explanation: "汉字与西文/数字之间建议加窄空格".into(),
                    });
                }
            }
            prev = Some((rel_off, c));
        }
    });
}

fn is_latin_or_digit(c: char) -> bool {
    c.is_ascii_alphabetic() || c.is_ascii_digit()
}

/// **Digit + unit spacing**, e.g. `5GB硬盘` → `5 GB 硬盘`.
///
/// Conservative: only fire when the digit-run is followed by a
/// known unit token AND the next char after the unit is Han (so we
/// don't break English contexts like `5GB max`).
///
/// Severity: low.
fn detect_digit_unit_space(text: &str, idx: &LineIndex, skip: &SkipTable, out: &mut Vec<Issue>) {
    // Multi-char units must come before their substrings (`min` before `m`)
    // so the longest match wins.
    const UNITS: &[&str] = &[
        "GB", "MB", "KB", "TB", "PB", "kg", "mg", "cm", "mm", "km",
        "min", "sec", "ms", "us", "ns", "Hz", "kHz", "MHz", "GHz",
        "h", "s", "m",
    ];

    skip.for_each_active_slice(text, |base_off, seg| {
        let bytes = seg.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            // Find a digit run.
            if !bytes[i].is_ascii_digit() {
                i += 1;
                continue;
            }
            let digit_start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            let after_digits = i;
            // Try to match a unit at this position.
            let rest = &seg[after_digits..];
            let mut matched_unit: Option<&str> = None;
            for u in UNITS {
                if rest.starts_with(u) {
                    // ensure the unit isn't part of a longer alpha token (e.g.
                    // `5GBmax` — we don't want to flag this).
                    let after_unit = after_digits + u.len();
                    let after_char = seg[after_unit..].chars().next();
                    let next_is_alpha = matches!(after_char, Some(c) if c.is_ascii_alphabetic());
                    if !next_is_alpha {
                        matched_unit = Some(u);
                        break;
                    }
                }
            }
            let Some(unit) = matched_unit else { continue };
            let after_unit = after_digits + unit.len();
            // Only fire if next char is Han.
            let Some(next_char) = seg[after_unit..].chars().next() else { continue };
            if !is_han(next_char) {
                continue;
            }
            let rel_end = after_unit + next_char.len_utf8();
            let abs_start = base_off + digit_start;
            let abs_end = base_off + rel_end;
            let original = &seg[digit_start..rel_end];
            let digits = &seg[digit_start..after_digits];
            let suggestion = format!("{} {} {}", digits, unit, next_char);
            out.push(Issue {
                line: idx.line_of(abs_start),
                col_start: abs_start as u32,
                col_end: abs_end as u32,
                severity: "low".into(),
                category: "digit_unit_space".into(),
                original: original.to_string(),
                suggestion,
                explanation: "数字与单位之间、单位与汉字之间建议加空格".into(),
            });
        }
    });
}

// ---------------------------------------------------------------------------
// In-module unit tests (doctest-adjacent quick checks). Full
// integration coverage lives in tests/cjk_proofread_test.rs.
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_input_no_issues() {
        assert!(proofread("").is_empty());
    }

    #[test]
    fn pure_ascii_no_issues() {
        assert!(proofread("Hello, world. How are you?").is_empty());
    }

    #[test]
    fn line_index_basic() {
        let idx = LineIndex::new("a\nbb\nccc");
        assert_eq!(idx.line_of(0), 1);
        assert_eq!(idx.line_of(1), 1);
        assert_eq!(idx.line_of(2), 2);
        assert_eq!(idx.line_of(5), 3);
    }

    #[test]
    fn is_han_basic() {
        assert!(is_han('汉'));
        assert!(is_han('字'));
        assert!(is_han('學')); // traditional
        assert!(!is_han('a'));
        assert!(!is_han('，'));
    }

    #[test]
    fn skips_yaml_frontmatter() {
        let doc = concat!(
            "---\n",
            "title: \"中文标题\",测试123\n",
            "tags: [笔记1, 非常的棒]\n",
            "---\n",
            "正文,\n",
        );
        let issues = proofread(doc);
        assert_eq!(issues.len(), 1, "expected only body comma, got {issues:#?}");
        assert_eq!(issues[0].line, 5);
        assert_eq!(issues[0].category, "punct_halfwidth");
    }

    #[test]
    fn skips_fenced_and_inline_code() {
        let doc = concat!(
            "```rust\n",
            "let s = \"汉字,测试123\"; // 非常的精彩 的的 5GB硬盘\n",
            "```\n",
            "~~~py\n",
            "print(\"你好,世界\")\n",
            "~~~\n",
            "使用 `汉字,abc` 与 ``a ` 测试,1`` 以及正文.\n",
        );
        let issues = proofread(doc);
        assert_eq!(issues.len(), 1, "expected only trailing period, got {issues:#?}");
        assert_eq!(issues[0].category, "punct_halfwidth");
        assert_eq!(issues[0].original, ".");
    }

    #[test]
    fn skips_urls_and_math_but_checks_link_labels() {
        let doc = concat!(
            "查看[中文,文档](https://example.com/汉字,123_(测试))和<https://a.b/中文,1>以及https://x.y/笔记2\n",
            "公式 $x + 汉字,1 = 2$ 与块级：\n",
            "$$\n",
            "\\text{中文,123} + 5GB硬盘\n",
            "$$\n",
        );
        let issues = proofread(doc);
        assert_eq!(issues.len(), 1, "expected only link label comma, got {issues:#?}");
        assert_eq!(issues[0].category, "punct_halfwidth");
        assert_eq!(issues[0].original, ",");
    }

    #[test]
    fn does_not_bleed_across_skipped_spans() {
        // Han before inline code followed by comma after inline code must NOT trigger.
        let doc = "汉字`code`,后面";
        let issues = proofread(doc);
        assert!(issues.is_empty(), "unexpected cross-span issue: {issues:#?}");
    }
}
