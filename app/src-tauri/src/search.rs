//! Global recursive search & replace across a directory tree.
//!
//! Walks `root` (following the caller-controlled path) and returns every line
//! in every text-ish file that matches `query`, capped at `max_results`.
//! Hidden directories and a small deny-list of heavy build/VCS directories
//! are skipped. The Aa / whole-word / regex toggles from GlobalSearch.vue map
//! onto [`MatchOptions`]; a bare query with all toggles off keeps the
//! original case-insensitive substring behavior.
//!
//! `search_replace` is the destructive sibling: it re-walks the same
//! candidate set, rewrites every file that contains a match through the
//! shared locked edit pipeline (`edit_note_text`, so legacy-encoded notes keep their encoding and
//! BOM), and reports a files-changed / replacements summary.
//!
//! This module is intentionally self-contained: register the commands from
//! BOTH compile roots (`lib.rs` and `runner.rs` — see the
//! command_registration_test drift guard) with `mod search;` and add
//! `search::search_in_dir` / `search::search_replace` to the
//! `invoke_handler!` lists.

use globset::GlobBuilder;
use regex_lite::Regex;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Instant;
use walkdir::WalkDir;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SearchHit {
    pub file: String,
    pub line: usize,
    pub snippet: String,
}

/// Advanced match toggles — 1:1 with the GlobalSearch.vue switches. All off
/// (the default) reproduces the original lowercase-substring search.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct MatchOptions {
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
}

/// Search result plus walk telemetry. `files_scanned` counts candidate files
/// the walker visited (read attempts included), `elapsed_ms` times the whole
/// blocking pass — surfaced in the GlobalSearch footer so a slow full-vault
/// walk never looks like a hang.
///
/// `truncated` is set when the walk stopped early because `max_results` hits
/// were already in hand: the returned list is then a *prefix* of the real
/// match set (and `files_scanned` only counts files inspected up to that
/// point — the early stop is the whole point of the cap). The GlobalSearch
/// panel surfaces this so a big vault never mistakes the capped list for the
/// full result set, and so the replace confirmation can say out loud that
/// matches beyond the displayed list are rewritten too.
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchOutcome {
    pub hits: Vec<SearchHit>,
    pub files_scanned: usize,
    pub elapsed_ms: u64,
    pub truncated: bool,
}

/// Summary of a cross-file replace pass. `errors` carries per-file reasons
/// (unreadable, undecodable bytes, write failure) so one bad note can't
/// silently swallow the rest of the batch.
#[derive(Serialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceSummary {
    pub files_changed: usize,
    pub replacements: usize,
    pub errors: Vec<String>,
    pub elapsed_ms: u64,
}

/// File extensions we are willing to open and scan. Anything else is skipped
/// without even opening the file, so binary assets won't slow the walker.
const ALLOWED_EXT: &[&str] = &["md", "markdown", "mdown", "mkd", "txt"];

/// Directory names that should never be descended into. We match by name
/// (not full path), which is enough for the usual suspects.
const SKIP_DIRS: &[&str] = &["node_modules", "target", ".git", "dist"];

#[tauri::command]
pub async fn search_in_dir(
    root: String,
    query: String,
    max_results: usize,
    options: Option<MatchOptions>,
    path_filter: Option<String>,
) -> Result<SearchOutcome, String> {
    // Recursive search reads file contents — an unguarded `root` would be a
    // "read any text file on disk" primitive for injected markup.
    super::commands::path_guard::ensure_authorized(&root)?;
    tauri::async_runtime::spawn_blocking(move || {
        search_in_dir_scoped(
            root,
            query,
            max_results,
            &options.unwrap_or_default(),
            path_filter.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("join: {e}"))?
}

/// Legacy 3-arg entry point kept for the agent-tools literal search
/// (`agent_tools.rs`) and `tests/search_test.rs`: default options, no path
/// filter, hits only.
pub fn search_in_dir_inner(
    root: String,
    query: String,
    max_results: usize,
) -> Result<Vec<SearchHit>, String> {
    Ok(search_in_dir_scoped(
        root,
        query,
        max_results,
        &MatchOptions::default(),
        None,
    )?
    .hits)
}

pub fn search_in_dir_scoped(
    root: String,
    query: String,
    max_results: usize,
    options: &MatchOptions,
    path_filter: Option<&str>,
) -> Result<SearchOutcome, String> {
    let started = Instant::now();
    if query.is_empty() {
        return Ok(SearchOutcome::default());
    }
    let matcher = build_matcher(&query, options)?;
    let mut hits: Vec<SearchHit> = Vec::new();
    let mut files_scanned: usize = 0;
    // Set exactly when the walk stops *because* the cap bound — there were
    // still uninspected candidate files or (mid-file) unread lines when
    // `max_results` filled up. A walk that finishes with exactly
    // `max_results` matches and nothing left over stays `false`.
    let mut truncated = false;

    for path in matching_files(Path::new(&root), path_filter) {
        if hits.len() >= max_results {
            truncated = true;
            break;
        }
        files_scanned += 1;
        // Read with the shared detection pipeline: `fs::read_to_string` used
        // to hard-fail on legacy-encoded (GBK / Big5 / ...) notes, which made
        // them invisible to global search even though the editor opened them
        // fine. Truly undecodable files still come back lossy with
        // `had_errors` — skip those, mirroring the old "unreadable → skip".
        let det = match super::commands::read_text_detected(&path) {
            Ok(d) => d,
            Err(_) => continue,
        };
        if det.had_errors {
            continue;
        }
        for (i, line) in det.content.lines().enumerate() {
            if hits.len() >= max_results {
                truncated = true;
                break;
            }
            if matcher.re.is_match(line) {
                // Cap snippet length so a single giant line can't blow up the IPC payload.
                let snippet: String = line.chars().take(200).collect();
                hits.push(SearchHit {
                    file: path.to_string_lossy().to_string(),
                    line: i + 1,
                    snippet,
                });
            }
        }
        if truncated {
            break;
        }
    }

    Ok(SearchOutcome {
        hits,
        files_scanned,
        elapsed_ms: started.elapsed().as_millis() as u64,
        truncated,
    })
}

#[tauri::command]
pub async fn search_replace(
    root: String,
    query: String,
    replacement: String,
    options: Option<MatchOptions>,
    path_filter: Option<String>,
) -> Result<ReplaceSummary, String> {
    // Same guard as search — a replace is a *write* primitive, so an
    // unguarded root would be even worse.
    super::commands::path_guard::ensure_authorized(&root)?;
    tauri::async_runtime::spawn_blocking(move || {
        search_replace_inner(
            root,
            query,
            replacement,
            &options.unwrap_or_default(),
            path_filter.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("join: {e}"))?
}

pub fn search_replace_inner(
    root: String,
    query: String,
    replacement: String,
    options: &MatchOptions,
    path_filter: Option<&str>,
) -> Result<ReplaceSummary, String> {
    let started = Instant::now();
    // An empty query would match everywhere; replacing "nothing" across a
    // vault is never what anyone wants. Refuse loudly.
    if query.is_empty() {
        return Err("search_replace: empty query".to_string());
    }
    let matcher = build_matcher(&query, options)?;
    let mut files_changed = 0usize;
    let mut replacements = 0usize;
    let mut errors: Vec<String> = Vec::new();

    for path in matching_files(Path::new(&root), path_filter) {
        let result = super::commands::edit_note_text(&path, |original| {
            let (next, count) = replace_preserving_eol(original, &matcher, &replacement);
            let changed = next != original;
            Ok((next, (count, changed)))
        });
        match result {
            Ok((_, (n, true))) => {
                files_changed += 1;
                replacements += n;
            }
            Ok(_) => {}
            Err(e) => errors.push(format!("{}: {e}", path.display())),
        }
    }

    Ok(ReplaceSummary {
        files_changed,
        replacements,
        errors,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

// ---------------------------------------------------------------------------
// Matcher — the pure core shared by search and replace.
// ---------------------------------------------------------------------------

/// Compiled query matcher. Built once per query by [`build_matcher`]; both
/// the search pass and the replace pass consume the same instance so they
/// can never disagree on what "a match" is.
pub struct Matcher {
    re: Regex,
    /// `true` when the user wrote the pattern themselves (regex mode) —
    /// replacement then honors `$1`-style capture expansion. Literal mode
    /// splices the replacement in verbatim, `$` and all.
    regex_mode: bool,
}

impl Matcher {
    /// Byte-offset spans of every non-overlapping match in `text`.
    #[allow(dead_code)]
    pub fn find_spans(&self, text: &str) -> Vec<(usize, usize)> {
        self.re.find_iter(text).map(|m| (m.start(), m.end())).collect()
    }

    /// Replace every match in `text`; returns the new text and how many
    /// replacements were made.
    #[allow(dead_code)]
    pub fn replace_in_text(&self, text: &str, replacement: &str) -> (String, usize) {
        let mut out = String::with_capacity(text.len());
        let count = self.append_replaced(&mut out, text, replacement);
        (out, count)
    }

    fn append_replaced(&self, out: &mut String, text: &str, replacement: &str) -> usize {
        let mut last = 0;
        let mut count = 0;
        if self.regex_mode {
            for captures in self.re.captures_iter(text) {
                let matched = captures.get(0).expect("capture zero is the whole match");
                out.push_str(&text[last..matched.start()]);
                captures.expand(replacement, out);
                last = matched.end();
                count += 1;
            }
        } else {
            for matched in self.re.find_iter(text) {
                out.push_str(&text[last..matched.start()]);
                out.push_str(replacement);
                last = matched.end();
                count += 1;
            }
        }
        out.push_str(&text[last..]);
        count
    }
}

/// Pure matcher construction — the single place where the Aa / whole-word /
/// regex toggles become a pattern. Keep it free of I/O; unit-tested below.
pub fn build_matcher(query: &str, opts: &MatchOptions) -> Result<Matcher, String> {
    let body = if opts.regex {
        query.to_string()
    } else {
        escape_regex(query)
    };
    let mut pattern = String::with_capacity(body.len() + 16);
    if !opts.case_sensitive {
        pattern.push_str("(?i)");
    }
    if opts.whole_word {
        // Non-capturing wrap so an alternation like `foo|bar` gets BOTH
        // boundaries (`\bfoo` + `bar\b` would be wrong).
        pattern.push_str("\\b(?:");
        pattern.push_str(&body);
        pattern.push_str(")\\b");
    } else {
        pattern.push_str(&body);
    }
    let re = Regex::new(&pattern).map_err(|e| format!("invalid pattern: {e}"))?;
    Ok(Matcher { re, regex_mode: opts.regex })
}

/// Escape regex metacharacters so a literal query matches itself. Same
/// character set as the frontend's `escapeRe` (GlobalSearch.vue).
pub fn escape_regex(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if "\\.+*?()|[]{}^$".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// Replace every match in `content` line-by-line, preserving each line's own
/// EOL (`\n`, `\r\n`, or none at EOF). Matching happens on the EOL-stripped
/// body so `^` / `$` / `\b` behave identically to the per-line search hits,
/// and CRLF archives don't get silently normalized to LF.
fn replace_preserving_eol(content: &str, matcher: &Matcher, replacement: &str) -> (String, usize) {
    let mut out = String::with_capacity(content.len());
    let mut total = 0usize;
    for line_with in content.split_inclusive('\n') {
        let (body, eol) = match line_with.strip_suffix('\n') {
            Some(rest) => match rest.strip_suffix('\r') {
                Some(b) => (b, "\r\n"),
                None => (rest, "\n"),
            },
            None => (line_with, ""),
        };
        total += matcher.append_replaced(&mut out, body, replacement);
        out.push_str(eol);
    }
    (out, total)
}

// ---------------------------------------------------------------------------
// Walker — shared candidate set for search and replace.
// ---------------------------------------------------------------------------

/// Walk `root` once and return every allowed text file whose workspace-
/// relative path passes `path_filter` (`None` / blank = everything).
fn matching_files<'a>(
    root: &'a Path,
    path_filter: Option<&str>,
) -> impl Iterator<Item = PathBuf> + 'a {
    let path_matches = path_filter
        .map(str::trim)
        .filter(|f| !f.is_empty())
        .map(compile_path_filter);
    let walker = WalkDir::new(root).follow_links(false).into_iter();
    walker.filter_entry(|e| {
        let name = e.file_name().to_string_lossy();
        // Skip dotfiles/dotdirs and the explicit deny-list.
        e.depth() == 0 || (!name.starts_with('.') && !SKIP_DIRS.iter().any(|d| name == *d))
    }).filter_map(move |result| {
        let entry = result.ok()?;
        if !entry.file_type().is_file() {
            return None;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase());
        if !ext
            .map(|e| ALLOWED_EXT.contains(&e.as_str()))
            .unwrap_or(false)
        {
            return None;
        }
        if let Some(matches) = &path_matches {
            // Normalize to `/` so a filter typed as `docs/` matches on
            // Windows too, where walkdir hands back `\`.
            let rel = path
                .strip_prefix(root)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/");
            if !matches(&rel) {
                return None;
            }
        }
        Some(entry.into_path())
    })
}

/// Path-filter matching. A plain substring (`docs/`) matches case-
/// insensitively anywhere in the relative path; a filter containing glob
/// metacharacters (`*.md`, `*/2024/*`) is matched as a glob against the
/// whole relative path, with `*` allowed to cross `/` (so `*.md` reaches
/// nested folders). An unparseable glob matches nothing — better a silent
/// empty result than a half-understood filter on a destructive pass.
fn compile_path_filter(f: &str) -> Box<dyn Fn(&str) -> bool> {
    if f.contains('*') || f.contains('?') {
        let glob = GlobBuilder::new(f)
            .case_insensitive(true)
            .literal_separator(false)
            .build()
            .ok()
            .map(|g| g.compile_matcher());
        return Box::new(move |rel| glob.as_ref().is_some_and(|g| g.is_match(rel)));
    }
    let substring = f.to_lowercase();
    Box::new(move |rel| rel.to_lowercase().contains(&substring))
}

#[cfg(test)]
mod matcher_tests {
    use super::*;

    fn m(query: &str) -> Matcher {
        build_matcher(query, &MatchOptions::default()).unwrap()
    }

    #[test]
    fn literal_is_case_insensitive_by_default() {
        assert_eq!(m("Needle").find_spans("a NEEDLE here"), vec![(2, 8)]);
    }

    #[test]
    fn case_sensitive_toggle() {
        let opts = MatchOptions {
            case_sensitive: true,
            ..Default::default()
        };
        let matcher = build_matcher("Needle", &opts).unwrap();
        assert!(matcher.find_spans("a NEEDLE here").is_empty());
        assert_eq!(matcher.find_spans("a Needle here"), vec![(2, 8)]);
    }

    #[test]
    fn whole_word_rejects_substring() {
        let opts = MatchOptions {
            whole_word: true,
            ..Default::default()
        };
        let matcher = build_matcher("cat", &opts).unwrap();
        // Only the standalone `cat` — not the one inside `concatenate`.
        assert_eq!(matcher.find_spans("concatenate the cat"), vec![(16, 19)]);
    }

    #[test]
    fn whole_word_wraps_alternation() {
        // Alternation only exists in regex mode (literal mode escapes `|`),
        // so exercise the boundary wrap through it.
        let opts = MatchOptions {
            whole_word: true,
            regex: true,
            ..Default::default()
        };
        let matcher = build_matcher("foo|bar", &opts).unwrap();
        // `foobar` must NOT match: both alternatives need both boundaries.
        assert_eq!(matcher.find_spans("foobar foo"), vec![(7, 10)]);
    }

    #[test]
    fn regex_mode_matches_alternation() {
        let opts = MatchOptions {
            regex: true,
            ..Default::default()
        };
        let matcher = build_matcher("h(i|ey)", &opts).unwrap();
        assert_eq!(matcher.find_spans("hey hi hello"), vec![(0, 3), (4, 6)]);
    }

    #[test]
    fn literal_dollars_are_not_expanded() {
        let matcher = m("(a)");
        let (out, n) = matcher.replace_in_text("x (a) y (a)", "$1");
        assert_eq!(n, 2);
        assert_eq!(out, "x $1 y $1");
    }

    #[test]
    fn regex_replacement_expands_captures() {
        let opts = MatchOptions {
            regex: true,
            ..Default::default()
        };
        let matcher = build_matcher("(\\w+)@(\\w+)", &opts).unwrap();
        let (out, n) = matcher.replace_in_text("mail bob@corp now", "$2:$1");
        assert_eq!(n, 1);
        assert_eq!(out, "mail corp:bob now");
    }

    #[test]
    fn invalid_regex_is_reported() {
        let opts = MatchOptions {
            regex: true,
            ..Default::default()
        };
        assert!(build_matcher("([unclosed", &opts).is_err());
        // Literal mode never fails — the query gets escaped.
        assert!(build_matcher("([unclosed", &MatchOptions::default()).is_ok());
    }

    #[test]
    fn default_mode_agrees_with_lowercase_contains() {
        // The pre-options implementation was
        // `line.to_lowercase().contains(&query.to_lowercase())`; the matcher
        // must keep agreeing so existing search behavior doesn't shift.
        for line in ["The Needle", "NEEDLE haystack", "no match here", "needle"] {
            for q in ["needle", "Needle", "THE", "zzz"] {
                let old = line.to_lowercase().contains(&q.to_lowercase());
                let new = !m(q).find_spans(line).is_empty();
                assert_eq!(old, new, "line={line:?} q={q:?}");
            }
        }
    }

    #[test]
    fn eol_style_is_preserved_per_line() {
        let matcher = m("a");
        let (out, n) = replace_preserving_eol("a\r\nb\r\nca", &matcher, "X");
        assert_eq!(out, "X\r\nb\r\ncX");
        assert_eq!(n, 2);
    }

    #[test]
    fn path_filter_substring_and_glob() {
        let path_matches = |path: &str, filter: &str| compile_path_filter(filter)(path);
        assert!(path_matches("docs/notes/a.md", "docs/"));
        assert!(!path_matches("src/a.md", "docs/"));
        assert!(path_matches("docs/a.md", "*.MD"));
        assert!(path_matches("deep/dir/notes/b.md", "*.md"));
        assert!(path_matches("notes/2024/x.md", "*/2024/*"));
        assert!(!path_matches("notes/2024/x.md", "2019/"));
    }
}
