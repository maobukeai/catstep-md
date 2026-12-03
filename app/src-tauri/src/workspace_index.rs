//! Workspace index — shared backbone for v2.0 features (F1 wikilinks/
//! backlinks, F3 tags panel, F6 Bases-style properties view).
//!
//! Scans the active workspace folder for `.md`/`.markdown` files, extracts
//! YAML front matter, wikilinks (`[[X]]`), `#tags`, and headings. Holds
//! everything in-memory; persists a JSON cache per workspace at
//! `<app_data_dir>/index/<sha256(folder)>.json` so warm starts are fast.
//!
//! A file watcher (notify) keeps the index live; on debounced changes the
//! affected file is re-scanned and an `solomd://index-updated` event is
//! emitted to the frontend.

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant, SystemTime};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use regex_lite::Regex;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use walkdir::WalkDir;

// ---------------------------------------------------------------------------
// Public types (match the TS interface in `app/src/lib/workspace-index.ts`).
// ---------------------------------------------------------------------------

/// One `- [ ]` / `- [x]` item, as found in a file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskRef {
    /// 1-based line number **in the file**, front matter included.
    ///
    /// Deliberately not the body-relative number `WikilinkRef::line` uses: the
    /// panel both jumps to this line and rewrites the checkbox on it, so an
    /// off-by-front-matter number would tick the wrong box.
    pub line: u32,
    /// The task text, marker and leading bullet stripped. Priority and due
    /// tokens are left in — the frontend parses those (`lib/tasks.ts`) so the
    /// syntax lives in one place rather than being written twice.
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexEntry {
    /// Absolute filesystem path.
    pub path: String,
    /// File name (without folder), e.g. `Welcome.md`.
    pub name: String,
    /// File name without extension — used as the canonical wikilink target.
    pub stem: String,
    /// Modification time (seconds since UNIX epoch).
    pub mtime: u64,
    /// File size in bytes.
    pub size: u64,
    /// Parsed YAML front matter (empty map if none).
    pub frontmatter: serde_json::Value,
    /// Outbound wikilinks (just the targets, not the alias / heading parts).
    pub wikilinks: Vec<WikilinkRef>,
    /// Tags found in body (`#tag`) and front matter (`tags: [...]`).
    pub tags: Vec<String>,
    /// Headings, e.g. `["Introduction", "Setup"]`.
    pub headings: Vec<String>,
    /// GFM task-list items (`- [ ]` / `- [x]`), for the workspace task panel.
    /// Defaults to empty when deserialized from an index cache written before
    /// this field existed.
    #[serde(default)]
    pub tasks: Vec<TaskRef>,
    /// First non-empty body line (front matter stripped), trimmed to 200 chars.
    pub summary: String,
    /// First H1 heading text (used for resolution by-title).
    pub title: Option<String>,
    /// F3 (v4.6) typed relationships: map `frontmatter key → list of canonical
    /// `[[ref]]`s`. Any non-reserved front-matter key whose value contains a
    /// wikilink. Mirrors `app/src/lib/relationships.ts::extractRelationships`.
    /// Defaults to empty for entries deserialized from an older index cache
    /// that predates this field.
    #[serde(default)]
    pub relationships: HashMap<String, Vec<String>>,
}

/// F3 — one inverse (referenced-by) edge resolved over the in-memory index.
#[derive(Debug, Clone, Serialize)]
pub struct ReferencedByRef {
    pub from_path: String,
    pub from_name: String,
    /// The forward-relationship front-matter key on the source note.
    pub via_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WikilinkRef {
    pub target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    /// 1-based line number where the link appears.
    pub line: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct BacklinkRef {
    pub from_path: String,
    pub from_name: String,
    pub line: u32,
    /// Three-line snippet: prev / matching / next line for context.
    pub context: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TagCount {
    pub tag: String,
    pub count: u32,
    /// Files (paths) that contain this tag.
    pub files: Vec<String>,
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

struct State {
    /// Workspace root currently watched (None until init).
    root: Option<PathBuf>,
    /// path -> entry
    entries: HashMap<PathBuf, IndexEntry>,
    /// notify watcher kept alive while index is active.
    _watcher: Option<RecommendedWatcher>,
}

static STATE: Lazy<RwLock<State>> = Lazy::new(|| {
    RwLock::new(State {
        root: None,
        entries: HashMap::new(),
        _watcher: None,
    })
});

// A full scan and a batch of watcher updates must not publish over each other
// or persist another workspace's entries under the wrong cache key.
static INDEX_UPDATE: Mutex<()> = Mutex::new(());

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

/// Add the vault (and its subtree) to the Tauri asset-protocol scope so
/// `convertFileSrc` URLs resolve for local images. Additive by design — see the
/// call site for why revoking is not an option.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn apply_workspace_asset_scope(app: &AppHandle, root: &Path) {
    let _ = app.asset_protocol_scope().allow_directory(root, true);
}

/// Mobile has no `asset_protocol_scope` in the same shape and no plain
/// filesystem vault paths; nothing to keep in step.
#[cfg(any(target_os = "android", target_os = "ios"))]
fn apply_workspace_asset_scope(_app: &AppHandle, _root: &Path) {}

#[tauri::command]
pub async fn workspace_index_init(app: AppHandle, folder: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || workspace_index_init_inner(app, folder))
        .await
        .map_err(|e| format!("join: {e}"))?
}

fn workspace_index_init_inner(app: AppHandle, folder: String) -> Result<usize, String> {
    let _update = INDEX_UPDATE.lock().map_err(|e| e.to_string())?;
    let root = PathBuf::from(&folder);
    if !root.is_dir() {
        return Err(format!("not a directory: {folder}"));
    }

    // This command is the app's canonical "a vault is now open" signal — the
    // frontend pushes `workspace.currentFolder` here on every workspace change
    // (App.vue watchEffect → workspaceIndex.setFolder). Registering the vault
    // as the authorized root for the file commands (read_file / write_file /
    // list_dir / …) here means the guard tracks the user's workspace without a
    // separate command or an extra round-trip. See `commands::path_guard`.
    //
    // SECURITY: the folder arrives as a plain string from the WebView, so it
    // must not be trusted with widening the guard on its own. Without the check
    // below, one `invoke('workspace_index_init', { folder: 'C:/' })` from
    // injected script would authorize the whole disk and every guard in the app
    // would become decorative. Only roots the user picked in a native dialog
    // (`user_pick::pick_user_path`) are accepted.
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use super::commands::path_guard;
        if !path_guard::is_approved(&folder) {
            // Single exception: on the first launch that has an opinion at all
            // (fresh install, or the first run after this guard shipped) the
            // approval store does not exist yet, and the vault the app restored
            // from its own settings has never been through a native picker.
            // Adopt it once. The store is written immediately afterwards and is
            // itself forbidden to the WebView, so it cannot be deleted to
            // re-open this door.
            if path_guard::store_exists() {
                return Err(format!(
                    "workspace folder was not chosen in a folder picker: {folder}"
                ));
            }
            path_guard::approve_root(&root)?;
        }
    }

    super::commands::path_guard::set_workspace_root(Some(&folder));

    // Keep the asset protocol (used by `convertFileSrc` to render local images)
    // in step with the vault. The static scope in tauri.conf.json only covers
    // the user's standard folders, so a vault on another drive would render
    // every image as a broken link. Grants are additive only: Tauri's scope has
    // no "un-forbid", so revoking the previous vault would permanently break
    // its images once the user switched back (forbid outranks allow). Every
    // folder that gets granted here went through the approval check above, so
    // the set only ever contains vaults the user actually opened.
    apply_workspace_asset_scope(&app, &root);

    // Reset state.
    {
        let mut s = STATE.write().map_err(|e| e.to_string())?;
        s.entries.clear();
        s.root = Some(root.clone());
        s._watcher = None;
    }

    // Try cache first (fast warm start). If cache is missing or stale per-file
    // mtimes are checked anyway during the rescan loop below, so no separate
    // freshness logic needed here.
    if let Some(cached) = load_cache(&app, &root) {
        let mut s = STATE.write().map_err(|e| e.to_string())?;
        for entry in cached {
            s.entries.insert(PathBuf::from(&entry.path), entry);
        }
    }

    // Queue changes even during the initial walk.
    let watcher = make_watcher(app.clone(), root.clone())?;
    scan_into(&root)?;
    {
        let mut s = STATE.write().map_err(|e| e.to_string())?;
        s._watcher = Some(watcher);
    }

    let count = STATE.read().map_err(|e| e.to_string())?.entries.len();
    save_cache(&app, &root)?;
    let _ = app.emit("solomd://index-updated", &"init");
    Ok(count)
}

#[tauri::command]
pub fn workspace_index_files() -> Result<Vec<IndexEntry>, String> {
    let s = STATE.read().map_err(|e| e.to_string())?;
    let mut v: Vec<IndexEntry> = s.entries.values().cloned().collect();
    v.sort_by_cached_key(|a| a.name.to_lowercase());
    Ok(v)
}

#[tauri::command]
pub async fn workspace_index_backlinks(target: String) -> Result<Vec<BacklinkRef>, String> {
    tauri::async_runtime::spawn_blocking(move || backlinks_inner(target))
        .await
        .map_err(|e| format!("join: {e}"))?
}

fn backlinks_inner(target: String) -> Result<Vec<BacklinkRef>, String> {
    let s = STATE.read().map_err(|e| e.to_string())?;
    let target_lc = target.to_lowercase();
    let matches: Vec<_> = s
        .entries
        .values()
        .filter_map(|entry| {
            let lines: Vec<_> = entry
                .wikilinks
                .iter()
                .filter(|link| link.target.to_lowercase() == target_lc)
                .map(|link| link.line)
                .collect();
            (!lines.is_empty()).then(|| (entry.path.clone(), entry.name.clone(), lines))
        })
        .collect();
    drop(s);
    let mut out = Vec::new();
    for (path, name, matches) in matches {
        let content = super::commands::read_text_detected(Path::new(&path))
            .map(|note| note.content)
            .unwrap_or_default();
        let lines: Vec<_> = content.lines().collect();
        for line in matches {
            out.push(BacklinkRef {
                from_path: path.clone(),
                from_name: name.clone(),
                line,
                context: backlink_context(&lines, line),
            });
        }
    }
    out.sort_by(|a, b| a.from_name.cmp(&b.from_name));
    Ok(out)
}

/// F3 — inverse relationships: notes whose front matter has a typed
/// relationship key pointing at `target`. Resolution mirrors
/// `workspace_index_resolve`'s precedence (stem → title → alias →
/// path-suffix), case-insensitive; the source note is self-excluded.
#[tauri::command]
pub fn workspace_index_referenced_by(target: String) -> Result<Vec<ReferencedByRef>, String> {
    let s = STATE.read().map_err(|e| e.to_string())?;
    let needle = target.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }

    // Resolve which entry `target` names (so refs by title/alias/stem all
    // collapse to one path). First-match wins, mirroring resolve precedence.
    let resolved_path: Option<String> = {
        let by_stem = s
            .entries
            .values()
            .find(|e| e.stem.to_lowercase() == needle);
        let by_title = || {
            s.entries.values().find(|e| {
                e.title
                    .as_ref()
                    .map(|t| t.to_lowercase() == needle)
                    .unwrap_or(false)
            })
        };
        let by_alias = || {
            s.entries.values().find(|e| {
                if let serde_json::Value::Object(map) = &e.frontmatter {
                    if let Some(a) = map.get("aliases").or_else(|| map.get("alias")) {
                        let mut names = Vec::new();
                        collect_alias_names(a, &mut names);
                        return names.iter().any(|n| n.to_lowercase() == needle);
                    }
                }
                false
            })
        };
        by_stem
            .or_else(by_title)
            .or_else(by_alias)
            .map(|e| e.path.clone())
    };

    let mut out: Vec<ReferencedByRef> = Vec::new();
    for entry in s.entries.values() {
        for (via_key, refs) in &entry.relationships {
            for reference in refs {
                let ref_target = parse_ref_target(reference).to_lowercase();
                // A ref matches if it names this target directly (stem/title/
                // alias) — compare to both the literal needle AND the resolved
                // entry's stem so e.g. `[[The Title]]` resolves to the file.
                let matches_needle = ref_target == needle;
                let matches_resolved = match &resolved_path {
                    Some(p) => s
                        .entries
                        .get(&PathBuf::from(p))
                        .map(|te| te.stem.to_lowercase() == ref_target)
                        .unwrap_or(false),
                    None => false,
                };
                if !(matches_needle || matches_resolved) {
                    continue;
                }
                // Self-exclusion: a note referencing itself isn't an inverse.
                if let Some(p) = &resolved_path {
                    if &entry.path == p {
                        continue;
                    }
                }
                out.push(ReferencedByRef {
                    from_path: entry.path.clone(),
                    from_name: entry.name.clone(),
                    via_key: via_key.clone(),
                });
            }
        }
    }
    out.sort_by(|a, b| {
        a.via_key
            .cmp(&b.via_key)
            .then_with(|| a.from_name.cmp(&b.from_name))
    });
    out.dedup_by(|a, b| a.from_path == b.from_path && a.via_key == b.via_key);
    Ok(out)
}

/// Collect alias names from a front-matter `aliases` value (string or array).
fn collect_alias_names(value: &serde_json::Value, out: &mut Vec<String>) {
    match value {
        serde_json::Value::String(s) => out.push(s.trim().to_string()),
        serde_json::Value::Array(arr) => {
            for v in arr {
                collect_alias_names(v, out);
            }
        }
        _ => {}
    }
}

#[tauri::command]
pub fn workspace_index_tags() -> Result<Vec<TagCount>, String> {
    let s = STATE.read().map_err(|e| e.to_string())?;
    let mut by_tag: HashMap<String, (u32, Vec<String>)> = HashMap::new();
    for entry in s.entries.values() {
        let mut seen_in_file: std::collections::HashSet<&str> = std::collections::HashSet::new();
        for tag in &entry.tags {
            if seen_in_file.insert(tag) {
                let e = by_tag.entry(tag.clone()).or_insert_with(|| (0, vec![]));
                e.0 += 1;
                e.1.push(entry.path.clone());
            }
        }
    }
    let mut out: Vec<TagCount> = by_tag
        .into_iter()
        .map(|(tag, (count, files))| TagCount { tag, count, files })
        .collect();
    out.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
    Ok(out)
}

#[tauri::command]
pub fn workspace_index_resolve(name: String) -> Result<Option<String>, String> {
    let s = STATE.read().map_err(|e| e.to_string())?;
    let needle = name.trim();
    if needle.is_empty() {
        return Ok(None);
    }
    let needle_lc = needle.to_lowercase();
    // 1. Exact stem match (case-insensitive)
    for entry in s.entries.values() {
        if entry.stem.to_lowercase() == needle_lc {
            return Ok(Some(entry.path.clone()));
        }
    }
    // 2. Title (H1) match
    for entry in s.entries.values() {
        if entry
            .title
            .as_ref()
            .map(|t| t.to_lowercase() == needle_lc)
            .unwrap_or(false)
        {
            return Ok(Some(entry.path.clone()));
        }
    }
    // 3. Alias match (frontmatter aliases / alias)
    for entry in s.entries.values() {
        if let serde_json::Value::Object(map) = &entry.frontmatter {
            if let Some(a) = map.get("aliases").or_else(|| map.get("alias")) {
                let mut names = Vec::new();
                collect_alias_names(a, &mut names);
                if names.iter().any(|n| n.to_lowercase() == needle_lc) {
                    return Ok(Some(entry.path.clone()));
                }
            }
        }
    }
    // 4. Path-suffix match — handles Obsidian-style [[folder/note]] where
    //    the target includes a folder component. Check if the absolute path
    //    ends with "/needle" or "/needle.md" (case-insensitive, normalized
    //    to forward slashes). This is the fix for wikilinks that previously
    //    fell through and created a new file instead of opening.
    {
        let needle_norm = needle_lc.replace('\\', "/");
        // strip optional .md suffix for suffix check
        let needle_no_ext = needle_norm
            .strip_suffix(".md")
            .unwrap_or(&needle_norm)
            .to_string();
        for entry in s.entries.values() {
            let path_norm = entry.path.replace('\\', "/").to_lowercase();
            // try with and without extension
            let needle_md = format!("{}.md", needle_no_ext);
            if path_norm.ends_with(&format!("/{}", needle_norm))
                || path_norm.ends_with(&format!("/{}", needle_no_ext))
                || path_norm.ends_with(&format!("/{}", needle_md))
            {
                return Ok(Some(entry.path.clone()));
            }
            // also handle needle already containing sub-path without leading slash
            // e.g. entry.path = ".../a/b/c.md", needle = "b/c" → already covered
        }
    }
    // 5. Substring match in stem (legacy fallback)
    for entry in s.entries.values() {
        if entry.stem.to_lowercase().contains(&needle_lc) {
            return Ok(Some(entry.path.clone()));
        }
    }
    Ok(None)
}

#[tauri::command]
pub async fn workspace_index_rescan(app: AppHandle) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || workspace_index_rescan_inner(app))
        .await
        .map_err(|e| format!("join: {e}"))?
}

fn workspace_index_rescan_inner(app: AppHandle) -> Result<usize, String> {
    let _update = INDEX_UPDATE.lock().map_err(|e| e.to_string())?;
    let root = {
        let s = STATE.read().map_err(|e| e.to_string())?;
        match &s.root {
            Some(r) => r.clone(),
            None => return Err("workspace not initialized".into()),
        }
    };
    scan_into(&root)?;
    save_cache(&app, &root)?;
    let _ = app.emit("solomd://index-updated", &"rescan");
    let count = STATE.read().map_err(|e| e.to_string())?.entries.len();
    Ok(count)
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

fn indexable_name(name: &std::ffi::OsStr) -> bool {
    let name = name.to_string_lossy();
    !name.starts_with('.') && !matches!(name.as_ref(), "node_modules" | "target" | "dist")
}

fn markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            ["md", "markdown", "mdown", "mkd"]
                .iter()
                .any(|md| ext.eq_ignore_ascii_case(md))
        })
}

fn scan_into(root: &Path) -> Result<(), String> {
    let mut new_entries: HashMap<PathBuf, IndexEntry> = HashMap::new();
    for entry in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| entry.depth() == 0 || indexable_name(entry.file_name()))
        .filter_map(|e| e.ok())
    {
        let path = entry.path();
        if !entry.file_type().is_file() || !markdown_path(path) {
            continue;
        }
        if let Ok(idx) = scan_file(path) {
            new_entries.insert(path.to_path_buf(), idx);
        }
    }
    let mut s = STATE.write().map_err(|e| e.to_string())?;
    s.entries = new_entries;
    Ok(())
}

/// Files larger than this are not full-text indexed: the scan keeps a stub
/// entry (filename-derived title) so the note still lists and wikilink-
/// resolves by stem, but the body is never read. A 100 MB log or dump in the
/// vault would otherwise be pulled into memory twice — during the rescan
/// walk AND again on every watcher change — stalling both.
const MAX_SCAN_FILE_BYTES: u64 = 4 * 1024 * 1024;

fn scan_file(path: &Path) -> Result<IndexEntry, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    if meta.len() > MAX_SCAN_FILE_BYTES {
        // Oversized: skip the full-text pass, keep only the title (the file
        // stem — frontmatter/first-heading would require reading the body).
        return Ok(IndexEntry {
            path: path.to_string_lossy().to_string(),
            name,
            stem: stem.clone(),
            mtime,
            size: meta.len(),
            frontmatter: serde_json::Value::Null,
            wikilinks: Vec::new(),
            tags: Vec::new(),
            headings: Vec::new(),
            tasks: Vec::new(),
            summary: String::new(),
            title: Some(stem.clone()),
            relationships: HashMap::new(),
        });
    }

    // Detection read: `fs::read_to_string` used to hard-fail on legacy
    // (GBK / Big5 / ...) encodings, which dropped those notes out of
    // backlinks / tags / properties entirely. Undecodable junk still comes
    // back lossy — treat it like the old read failure (not indexed).
    let det = super::commands::read_text_detected(path).map_err(|e| e.to_string())?;
    if det.had_errors {
        return Err(format!(
            "not decodable as {} text",
            det.encoding
        ));
    }
    let raw = det.content;

    let (frontmatter, body, header_lines) = split_front_matter(&raw);
    let frontmatter_json: serde_json::Value = match frontmatter {
        Some(fm) => {
            serde_yaml::from_str::<serde_json::Value>(fm).unwrap_or(serde_json::Value::Null)
        }
        None => serde_json::Value::Null,
    };

    let wikilinks = extract_wikilinks(body, header_lines);
    let mut tags = extract_body_tags(body);
    if let serde_json::Value::Object(map) = &frontmatter_json {
        if let Some(t) = map.get("tags") {
            collect_yaml_tags(t, &mut tags);
        }
    }
    tags.sort();
    tags.dedup();

    let headings = extract_headings(body);
    let tasks = extract_tasks(body, header_lines);
    let title = extract_title(&frontmatter_json, &headings);
    let summary = extract_summary(body);
    let relationships = extract_relationships(&frontmatter_json);

    Ok(IndexEntry {
        path: path.to_string_lossy().to_string(),
        name,
        stem,
        mtime,
        size: meta.len(),
        frontmatter: frontmatter_json,
        wikilinks,
        tags,
        headings,
        tasks,
        summary,
        title,
        relationships,
    })
}

// ---------------------------------------------------------------------------
// F3 — typed relationships extraction (mirrors lib/relationships.ts).
// ---------------------------------------------------------------------------

/// Front-matter keys that are structural and never count as a typed
/// relationship even if they contain a wikilink. Must stay byte-for-byte in
/// sync with `RESERVED_RELATIONSHIP_KEYS` in `app/src/lib/relationships.ts`.
/// `_`-prefixed keys are also reserved (handled in `is_reserved_key`).
const RESERVED_RELATIONSHIP_KEYS: &[&str] = &[
    "title",
    "aliases",
    "alias",
    "tags",
    "tag",
    "status",
    "date",
    "created",
    "modified",
    "updated",
    "icon",
    "color",
    "colour",
    "cssclass",
    "cssclasses",
    "publish",
    "permalink",
    "inbox",
];

fn is_reserved_key(key: &str) -> bool {
    let k = key.trim();
    if k.is_empty() || k.starts_with('_') {
        return true;
    }
    let lc = k.to_lowercase();
    RESERVED_RELATIONSHIP_KEYS.iter().any(|r| *r == lc)
}

/// Collect every wikilink in `text`, returning each in canonical `[[target]]`
/// form (alias / heading stripped). Mirrors the regex used by
/// `extract_wikilinks`.
fn refs_in_str(text: &str, out: &mut Vec<String>) {
    static RE: Lazy<Regex> =
        Lazy::new(|| Regex::new(r"\[\[([^\[\]\n]+?)\]\]").expect("wikilink regex"));
    for cap in RE.captures_iter(text) {
        let inner = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let target_raw = match inner.split_once('|') {
            Some((t, _)) => t.trim().to_string(),
            None => inner.trim().to_string(),
        };
        let target = match target_raw.split_once('#') {
            Some((t, _)) => t.trim().to_string(),
            None => target_raw,
        };
        if !target.is_empty() {
            out.push(format!("[[{target}]]"));
        }
    }
}

/// Recurse into a front-matter value collecting wikilink refs (string scalars
/// and arrays of strings, at any depth).
fn collect_refs(value: &serde_json::Value, out: &mut Vec<String>) {
    match value {
        serde_json::Value::String(s) => refs_in_str(s, out),
        serde_json::Value::Array(arr) => {
            for v in arr {
                collect_refs(v, out);
            }
        }
        _ => {}
    }
}

/// Extract typed relationships from parsed front matter: every non-reserved
/// key whose value contains at least one wikilink, mapped to its canonical
/// `[[ref]]` list. Mirrors `extractRelationships` in `lib/relationships.ts`.
fn extract_relationships(fm: &serde_json::Value) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    if let serde_json::Value::Object(map) = fm {
        for (key, value) in map {
            if is_reserved_key(key) {
                continue;
            }
            let mut refs = Vec::new();
            collect_refs(value, &mut refs);
            if !refs.is_empty() {
                out.insert(key.clone(), refs);
            }
        }
    }
    out
}

/// Strip `[[ ]]` (and any `#heading` / `|alias`) from a ref, returning the
/// bare target stem.
fn parse_ref_target(reference: &str) -> String {
    let mut v = Vec::new();
    refs_in_str(reference, &mut v);
    if let Some(first) = v.first() {
        // first is `[[target]]`
        return first
            .trim_start_matches("[[")
            .trim_end_matches("]]")
            .to_string();
    }
    reference.trim().to_string()
}

pub(crate) fn split_front_matter(raw: &str) -> (Option<&str>, &str, u32) {
    let trimmed = raw.trim_start_matches('\u{feff}');
    let mut lines = trimmed.split_inclusive('\n');
    let Some(open) = lines.next().filter(|line| line.trim_end() == "---") else {
        return (None, raw, 0);
    };
    let mut offset = open.len();
    for (i, line) in lines.enumerate() {
        if matches!(line.trim_end(), "---" | "...") {
            return (
                Some(&trimmed[open.len()..offset]),
                &trimmed[offset + line.len()..],
                i as u32 + 2,
            );
        }
        offset += line.len();
    }
    (None, raw, 0)
}

pub(crate) fn extract_wikilinks(body: &str, header_lines: u32) -> Vec<WikilinkRef> {
    static RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"\[\[([^\[\]\n]+?)\]\]").expect("wikilink regex")
    });
    let mut out = Vec::new();
    for (line_idx, line) in body.lines().enumerate() {
        for cap in RE.captures_iter(line) {
            let inner = cap.get(1).map(|m| m.as_str()).unwrap_or("");
            // Form: target[#heading][|alias]
            let (target_raw, alias) = match inner.split_once('|') {
                Some((t, a)) => (t.trim().to_string(), Some(a.trim().to_string())),
                None => (inner.trim().to_string(), None),
            };
            let (target, heading) = match target_raw.split_once('#') {
                Some((t, h)) => (t.trim().to_string(), Some(h.trim().to_string())),
                None => (target_raw, None),
            };
            if target.is_empty() {
                continue;
            }
            out.push(WikilinkRef {
                target,
                heading,
                alias,
                line: header_lines + line_idx as u32 + 1,
            });
        }
    }
    out
}

fn extract_body_tags(body: &str) -> Vec<String> {
    // Hand-rolled scanner — `regex-lite` does NOT support Unicode classes
    // (`\p{L}` / `\p{N}`), and trying to compile such a pattern panics at
    // runtime. We use `char::is_alphanumeric` which IS Unicode-aware.
    let mut out = Vec::new();
    let mut in_fence = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        // Strip inline code spans (cheap pass) before scanning.
        let stripped = strip_inline_code(line);
        scan_tags_in_line(&stripped, &mut out);
    }
    out
}

fn scan_tags_in_line(line: &str, out: &mut Vec<String>) {
    let bytes = line.as_bytes();
    let mut chars = line.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        if c != '#' {
            continue;
        }
        // `#` must be at start of line OR preceded by whitespace.
        if i > 0 {
            let prev = bytes[i - 1];
            if !(prev as char).is_whitespace() {
                continue;
            }
        }
        // First char of tag must be alphanumeric (Unicode-aware).
        let mut tag = String::new();
        // Peek next char.
        let first = match chars.peek() {
            Some(&(_, ch)) if ch.is_alphanumeric() => ch,
            _ => continue,
        };
        chars.next();
        tag.push(first);
        // Subsequent chars: alphanumeric or `_` `/` `-`.
        while let Some(&(_, ch)) = chars.peek() {
            if ch.is_alphanumeric() || ch == '_' || ch == '/' || ch == '-' {
                tag.push(ch);
                chars.next();
            } else {
                break;
            }
        }
        if !tag.is_empty() {
            // a) Tag must be followed by whitespace or end-of-line — otherwise
            //    it is likely a CSS property value (e.g. `#488878;`).
            if let Some(&(_, ch)) = chars.peek() {
                if !ch.is_whitespace() {
                    continue;
                }
            }
            // b) 6-char pure hex string → almost certainly a colour code.
            if tag.len() == 6 && tag.chars().all(|c| c.is_ascii_hexdigit()) {
                continue;
            }
            // c) In table rows, skip purely numeric "tags" — they are rankings
            //    (#1, #2, #3) or issue/row numbers (#12, #26), not real tags.
            if tag.chars().all(|c| c.is_ascii_digit()) && line.trim_start().starts_with('|') {
                continue;
            }
            out.push(tag);
        }
    }
}

fn strip_inline_code(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_code = false;
    for ch in s.chars() {
        if ch == '`' {
            in_code = !in_code;
            out.push(' ');
        } else if in_code {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

fn collect_yaml_tags(value: &serde_json::Value, out: &mut Vec<String>) {
    match value {
        serde_json::Value::String(s) => {
            for piece in s.split(|c: char| c == ',' || c.is_whitespace()) {
                let t = piece.trim().trim_start_matches('#');
                if !t.is_empty() {
                    out.push(t.to_string());
                }
            }
        }
        serde_json::Value::Array(arr) => {
            for v in arr {
                collect_yaml_tags(v, out);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_strip_inline_code_basic() {
        let stripped = strip_inline_code("purple bg `#1A1033` + text `#9B7EE0`");
        assert!(!stripped.contains('#'), "inline code should be stripped: {:?}", stripped);
    }

    #[test]
    fn test_body_tags_skip_inline_code() {
        let body = "- Active item: purple bg `#1A1033` + text `#9B7EE0` + fontWeight 600\n- Inactive: no fill + text `#94A3B8`\n- Sub-item: padding `[8,12,8,40]`, fontSize 13\n\n#real-tag";
        let tags = extract_body_tags(body);
        assert!(tags.contains(&"real-tag".to_string()), "should find #real-tag");
        assert!(!tags.iter().any(|t| t.contains("9B7EE0")), "should NOT pick up hex color from inline code");
        assert!(!tags.iter().any(|t| t.contains("1A1033")), "should NOT pick up hex color from inline code");
        assert!(!tags.iter().any(|t| t.contains("94A3B8")), "should NOT pick up hex color from inline code");
    }

    #[test]
    fn test_table_backtick_hex_colors() {
        // Exact user-reported lines with backtick-enclosed hex colors in table cells
        let lines = [
            "| `#ffffff` | `#111B27` | Card bg |",
            "| `#f1f5f9` | `#1E293B` | Gray bg / status |",
            "| `#e2e8f0` | `#1E293B` | Dividers |",
        ];
        for line in &lines {
            let stripped = strip_inline_code(line);
            // After stripping inline code, no `#` should remain
            assert!(
                !stripped.contains('#'),
                "strip_inline_code should remove # from backtick content in: {:?} → {:?}",
                line, stripped
            );
        }
        // Full extraction should find zero tags
        let body = lines.join("\n");
        let tags = extract_body_tags(&body);
        assert!(
            tags.is_empty(),
            "backtick-enclosed hex colors should NOT be tags, found: {:?}",
            tags
        );
    }

    #[test]
    fn test_table_no_backtick_hex_colors() {
        // Same content WITHOUT backticks — hex filter should catch them
        let lines = [
            "| #ffffff | #111B27 | Card bg |",
            "| #f1f5f9 | #1E293B | Gray bg / status |",
            "| #e2e8f0 | #1E293B | Dividers |",
        ];
        let body = lines.join("\n");
        let tags = extract_body_tags(&body);
        assert!(
            tags.is_empty(),
            "hex colors without backticks should be filtered by hex check, found: {:?}",
            tags
        );
    }

    #[test]
    fn test_link_anchor_not_tag() {
        // Markdown link: (#12-tab-可见性规则) — # is preceded by '(' not whitespace
        let line = "12. [Tab 可见性规则](#12-tab-可见性规则)";
        let mut tags = vec![];
        scan_tags_in_line(line, &mut tags);
        assert!(
            tags.is_empty(),
            "link anchor #12 should NOT be a tag, found: {:?}",
            tags
        );
    }

    #[test]
    fn hex_colors_not_tags() {
        let mut tags = vec![];
        // CSS-like contexts — semicolons / non-space after hex → filtered by boundary
        scan_tags_in_line("color: #488878;", &mut tags);
        scan_tags_in_line("bg: #9B7EE0 solid", &mut tags);
        // Valid tags (non-table lines — numeric tags OK)
        scan_tags_in_line("see #TaskOn here", &mut tags);
        scan_tags_in_line("ref #1 and #12 ok", &mut tags);
        assert_eq!(tags, vec!["TaskOn", "1", "12"]);
    }

    #[test]
    fn table_numeric_not_tags() {
        // Rankings and issue numbers in table rows should be excluded
        let mut tags = vec![];
        scan_tags_in_line("| P67 | #1 DeFi_Whale 12,800pts, #2 CryptoKing |", &mut tags);
        scan_tags_in_line("| #1 (center) | highest | amber |", &mut tags);
        scan_tags_in_line("| #26 Community Wizard preview |", &mut tags);
        // Non-table numeric tags still valid
        scan_tags_in_line("see #12 here", &mut tags);
        assert_eq!(tags, vec!["12"]);
    }

    #[test]
    fn hex_colors_in_table_not_tags() {
        // Exact user-reported line: hex colors in markdown table cells, no backticks
        let line = "| Theme | Dark (#0A0F1A bg, #111B27 cards) |";
        let mut tags = vec![];
        scan_tags_in_line(line, &mut tags);
        assert!(
            tags.is_empty(),
            "hex colors in table should NOT be tags, but found: {:?}",
            tags
        );
    }

    #[test]
    fn test_body_tags_skip_table_inline_code() {
        let body = "\
| 属性 | 值 |
|------|-----|
| 页面背景 | `#0A0F1A` (深色) |
| Header 背景 | `#0F172A` |
| 卡片背景 | `#111B27` |
| 边框 | `#1E293B` |
| Primary 强调色 | `#F59E0B` (amber) |
| 主文本 | `#F1F5F9` |
| 次级文本 | `#94A3B8` |
| 按钮主色 | `#F59E0B` fill, `#000000` text |
| 状态绿 | `#48BB78` (completed/claimed) |
| 状态灰 | `#64748B` (locked/disabled) |
";
        let tags = extract_body_tags(body);
        let hex_tags: Vec<&String> = tags.iter().filter(|t| t.chars().all(|c| c.is_ascii_hexdigit())).collect();
        assert!(
            hex_tags.is_empty(),
            "hex color codes inside backticks should NOT be tags, but found: {:?}",
            hex_tags
        );
    }

    // -----------------------------------------------------------------------
    // F3 — typed relationships extraction (mirrors lib/relationships.ts).
    // -----------------------------------------------------------------------

    fn fm(yaml: &str) -> serde_json::Value {
        serde_yaml::from_str::<serde_json::Value>(yaml).unwrap_or(serde_json::Value::Null)
    }

    #[test]
    fn relationships_scalar_and_array() {
        let v = fm("belongs_to: \"[[b]]\"\ncites:\n  - \"[[a]]\"\n  - \"[[c]]\"");
        let rel = extract_relationships(&v);
        assert_eq!(rel.get("belongs_to").unwrap(), &vec!["[[b]]".to_string()]);
        assert_eq!(
            rel.get("cites").unwrap(),
            &vec!["[[a]]".to_string(), "[[c]]".to_string()]
        );
    }

    #[test]
    fn relationships_arbitrary_custom_key() {
        let v = fm("author: \"[[jane]]\"");
        let rel = extract_relationships(&v);
        assert_eq!(rel.get("author").unwrap(), &vec!["[[jane]]".to_string()]);
    }

    #[test]
    fn relationships_reserved_keys_excluded() {
        let v = fm("title: \"[[x]]\"\ntags:\n  - \"[[y]]\"\nrelated_to: \"[[z]]\"");
        let rel = extract_relationships(&v);
        assert!(!rel.contains_key("title"));
        assert!(!rel.contains_key("tags"));
        assert_eq!(rel.get("related_to").unwrap(), &vec!["[[z]]".to_string()]);
    }

    #[test]
    fn relationships_underscore_prefixed_excluded() {
        let v = fm("_internal: \"[[a]]\"\ncites: \"[[b]]\"");
        let rel = extract_relationships(&v);
        assert!(!rel.contains_key("_internal"));
        assert!(rel.contains_key("cites"));
    }

    #[test]
    fn relationships_non_wikilink_ignored() {
        let v = fm("status: draft\ncount: 3\nbelongs_to: \"[[b]]\"");
        let rel = extract_relationships(&v);
        assert_eq!(rel.len(), 1);
        assert!(rel.contains_key("belongs_to"));
    }

    #[test]
    fn relationships_alias_heading_collapse() {
        let v = fm("ref: \"[[Paper A|the paper]]\"\nsee: \"[[Doc#Heading]]\"");
        let rel = extract_relationships(&v);
        assert_eq!(rel.get("ref").unwrap(), &vec!["[[Paper A]]".to_string()]);
        assert_eq!(rel.get("see").unwrap(), &vec!["[[Doc]]".to_string()]);
    }

    #[test]
    fn is_reserved_key_matches_ts_set() {
        assert!(is_reserved_key("_foo"));
        assert!(is_reserved_key("Title"));
        assert!(is_reserved_key("CSSClass"));
        assert!(!is_reserved_key("belongs_to"));
        assert!(!is_reserved_key("cites"));
    }

    #[test]
    fn parse_ref_target_strips_brackets() {
        assert_eq!(parse_ref_target("[[b]]"), "b");
        assert_eq!(parse_ref_target("[[a|alias]]"), "a");
        assert_eq!(parse_ref_target("[[a#h]]"), "a");
        assert_eq!(parse_ref_target("plain"), "plain");
    }

    /// Build a synthetic index in STATE and assert referenced_by resolves the
    /// inverse edges (stem + self-exclusion). Uses the real STATE lock so the
    /// command path is exercised end-to-end.
    #[test]
    fn referenced_by_resolves_inverse_with_self_exclusion() {
        fn entry(stem: &str, fm_yaml: &str) -> IndexEntry {
            let fmv = fm(fm_yaml);
            IndexEntry {
                path: format!("/{stem}.md"),
                name: format!("{stem}.md"),
                stem: stem.to_string(),
                mtime: 0,
                size: 0,
                relationships: extract_relationships(&fmv),
                frontmatter: fmv,
                wikilinks: vec![],
                tags: vec![],
                headings: vec![],
                tasks: vec![],
                summary: String::new(),
                title: None,
            }
        }
        {
            let mut s = STATE.write().unwrap();
            s.entries.clear();
            for e in [
                entry("a", "belongs_to: \"[[b]]\"\ncites: \"[[c]]\"\nself: \"[[a]]\""),
                entry("b", ""),
                entry("c", ""),
            ] {
                s.entries.insert(PathBuf::from(&e.path), e);
            }
        }

        let b_inv = workspace_index_referenced_by("b".into()).unwrap();
        assert_eq!(b_inv.len(), 1);
        assert_eq!(b_inv[0].from_path, "/a.md");
        assert_eq!(b_inv[0].via_key, "belongs_to");

        let c_inv = workspace_index_referenced_by("c".into()).unwrap();
        assert_eq!(c_inv.len(), 1);
        assert_eq!(c_inv[0].via_key, "cites");

        // a.md's self-reference must NOT show up as an inverse on a.md.
        let a_inv = workspace_index_referenced_by("a".into()).unwrap();
        assert!(a_inv.is_empty(), "self-reference must be excluded: {a_inv:?}");

        // --- Second scenario (same test fn so the two never race over the
        // shared STATE lock, which cargo would otherwise run in parallel) ---
        fn entry_titled(stem: &str, title: Option<&str>, fm_yaml: &str) -> IndexEntry {
            let fmv = fm(fm_yaml);
            IndexEntry {
                path: format!("/{stem}.md"),
                name: format!("{stem}.md"),
                stem: stem.to_string(),
                mtime: 0,
                size: 0,
                relationships: extract_relationships(&fmv),
                frontmatter: fmv,
                wikilinks: vec![],
                tags: vec![],
                headings: vec![],
                tasks: vec![],
                summary: String::new(),
                title: title.map(|s| s.to_string()),
            }
        }
        {
            let mut s = STATE.write().unwrap();
            s.entries.clear();
            for e in [
                entry_titled("a", None, "related_to: \"[[The Topic]]\""),
                entry_titled("t", Some("The Topic"), ""),
            ] {
                s.entries.insert(PathBuf::from(&e.path), e);
            }
        }
        let t_inv = workspace_index_referenced_by("The Topic".into()).unwrap();
        assert_eq!(t_inv.len(), 1, "title resolution: {t_inv:?}");
        assert_eq!(t_inv[0].from_path, "/a.md");
        assert_eq!(t_inv[0].via_key, "related_to");

        // Cleanup so we don't leak state into other tests.
        STATE.write().unwrap().entries.clear();
    }
}

fn extract_headings(body: &str) -> Vec<String> {
    static RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^(#{1,6})\s+(.+?)\s*$").expect("heading regex"));
    let mut out = Vec::new();
    let mut in_fence = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some(cap) = RE.captures(line) {
            if let Some(m) = cap.get(2) {
                out.push(m.as_str().trim().to_string());
            }
        }
    }
    out
}

/// GFM task-list items outside fenced code, with physical file line numbers.
fn extract_tasks(body: &str, header_lines: u32) -> Vec<TaskRef> {
    static RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$").expect("task regex")
    });
    let mut out = Vec::new();
    let mut in_fence = false;
    for (idx, line) in body.lines().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        if let Some(cap) = RE.captures(line) {
            let done = cap.get(1).map(|m| m.as_str() != " ").unwrap_or(false);
            let text = cap.get(2).map(|m| m.as_str().trim().to_string()).unwrap_or_default();
            if text.is_empty() {
                continue;
            }
            out.push(TaskRef {
                line: header_lines + idx as u32 + 1,
                text,
                done,
            });
        }
    }
    out
}

fn extract_title(fm: &serde_json::Value, headings: &[String]) -> Option<String> {
    if let serde_json::Value::Object(map) = fm {
        if let Some(serde_json::Value::String(t)) = map.get("title") {
            let trimmed = t.trim().to_string();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    headings.first().cloned()
}

fn extract_summary(body: &str) -> String {
    let mut in_fence = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let cleaned: String = trimmed
            .chars()
            .take(200)
            .collect();
        return cleaned;
    }
    String::new()
}

// ---------------------------------------------------------------------------
// Watcher
// ---------------------------------------------------------------------------

fn make_watcher(app: AppHandle, root: PathBuf) -> Result<RecommendedWatcher, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        if let Ok(event) = result {
            if matches!(
                event.kind,
                EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
            ) {
                let _ = tx.send(event.paths);
            }
        }
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;

    // One worker per watcher. Dropping the watcher disconnects its sender.
    // A burst of saves creates a single batch instead of one OS thread per event.
    std::thread::Builder::new()
        .name("workspace-index".into())
        .spawn(move || {
            while let Ok(first) = rx.recv() {
                let mut paths: HashSet<_> = first.into_iter().collect();
                let end = Instant::now() + Duration::from_millis(200);
                while let Some(left) = end.checked_duration_since(Instant::now()) {
                    match rx.recv_timeout(left) {
                        Ok(more) => paths.extend(more),
                        Err(_) => break,
                    }
                }
                if let Err(error) = apply_watcher_batch(&app, &root, paths) {
                    tracing::warn!("workspace index update failed: {error}");
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok(watcher)
}

fn apply_watcher_batch(
    app: &AppHandle,
    root: &Path,
    paths: HashSet<PathBuf>,
) -> Result<(), String> {
    let _update = INDEX_UPDATE.lock().map_err(|e| e.to_string())?;
    let state = STATE.read().map_err(|e| e.to_string())?;
    if state.root.as_deref() != Some(root) {
        return Ok(());
    }
    let mut files = Vec::new();
    let mut rescan = false;
    for path in paths {
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        if !relative.iter().all(indexable_name) {
            continue;
        }
        // Platforms may report only the directory when a tree is moved.
        // A removed directory no longer has metadata; recognize its old descendants.
        if path.is_dir()
            || (!path.exists()
                && state
                    .entries
                    .keys()
                    .any(|p| p != &path && p.starts_with(&path)))
        {
            rescan = true;
            break;
        }
        if markdown_path(&path) {
            files.push(path);
        }
    }
    drop(state);
    let changed = if rescan {
        scan_into(root)?;
        true
    } else {
        let mut changed = false;
        for path in files {
            let entry = fs::symlink_metadata(&path)
                .ok()
                .filter(|m| m.is_file())
                .and_then(|_| scan_file(&path).ok());
            let mut state = STATE.write().map_err(|e| e.to_string())?;
            if let Some(entry) = entry {
                state.entries.insert(path, entry);
                changed = true;
            } else {
                changed |= state.entries.remove(&path).is_some();
            }
        }
        changed
    };
    if changed {
        save_cache(app, root)?;
        let _ = app.emit("solomd://index-updated", &"watch");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Cache (JSON on disk per workspace)
// ---------------------------------------------------------------------------

fn cache_path(app: &AppHandle, root: &Path) -> Option<PathBuf> {
    let app_data = app.path().app_data_dir().ok()?;
    let mut hasher = Sha256::new();
    hasher.update(root.to_string_lossy().as_bytes());
    let hash = format!("{:x}", hasher.finalize());
    let dir = app_data.join("index");
    let _ = fs::create_dir_all(&dir);
    // Older caches contain body-relative backlink line numbers.
    Some(dir.join(format!("{}-v2.json", &hash[..16])))
}

fn save_cache(app: &AppHandle, root: &Path) -> Result<(), String> {
    let path = match cache_path(app, root) {
        Some(p) => p,
        None => return Ok(()),
    };
    let s = STATE.read().map_err(|e| e.to_string())?;
    let entries: Vec<&IndexEntry> = s.entries.values().collect();
    let json = serde_json::to_vec(&entries).map_err(|e| e.to_string())?;
    drop(s);
    super::commands::atomic_write(&path, &json)
}

fn load_cache(app: &AppHandle, root: &Path) -> Option<Vec<IndexEntry>> {
    let path = cache_path(app, root)?;
    if !path.exists() {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

// Helper for backlink context.
pub(crate) fn backlink_context(lines: &[&str], line_no: u32) -> Vec<String> {
    let i = (line_no as usize).saturating_sub(1);
    let prev = if i > 0 { lines.get(i - 1) } else { None };
    let cur = lines.get(i);
    let next = lines.get(i + 1);
    [prev, cur, next]
        .iter()
        .filter_map(|x| x.map(|s| s.to_string()))
        .collect()
}

#[cfg(test)]
mod task_scan_tests {
    fn extract_tasks(raw: &str) -> Vec<super::TaskRef> {
        let (_, body, header_lines) = super::split_front_matter(raw);
        super::extract_tasks(body, header_lines)
    }

    #[test]
    fn horizontal_rule_above_a_task_is_not_an_unclosed_yaml_header() {
        let tasks = extract_tasks("---\n\n- [ ] ship it\n");
        assert_eq!(tasks[0].line, 3);
    }

    #[test]
    fn backlink_line_and_context_include_the_frontmatter_offset() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.md");
        for (header, line) in [
            ("", 2),
            ("---\n---\n", 4),
            ("---\ntitle: '[[metadata]]'\n...\n", 5),
            ("---\r\ntitle: Windows\r\n---\r\n", 5),
        ] {
            let content = format!("{header}before\nsee [[target]]\nafter\n");
            std::fs::write(&path, &content).unwrap();
            let entry = super::scan_file(&path).unwrap();
            assert_eq!(entry.wikilinks.len(), 1);
            assert_eq!(entry.wikilinks[0].line, line);
            let lines: Vec<_> = content.lines().collect();
            assert_eq!(
                super::backlink_context(&lines, line),
                ["before", "see [[target]]", "after"]
            );
        }
    }

    #[test]
    fn finds_open_and_done_items_with_file_line_numbers() {
        let raw = "---\ntitle: x\n---\n\n# Heading\n\n- [ ] first\n- [x] second\n";
        let tasks = extract_tasks(raw);
        assert_eq!(tasks.len(), 2);
        // Line 7 in the FILE, not line 4 of the body — the panel rewrites the
        // checkbox on this line.
        assert_eq!(tasks[0].line, 7);
        assert_eq!(tasks[0].text, "first");
        assert!(!tasks[0].done);
        assert_eq!(tasks[1].line, 8);
        assert!(tasks[1].done);
    }

    #[test]
    fn ignores_task_shaped_lines_inside_fenced_code() {
        let raw = "- [ ] real\n\n```sh\n- [ ] not a task\n```\n\n- [x] also real\n";
        let tasks = extract_tasks(raw);
        assert_eq!(
            tasks.iter().map(|t| t.text.as_str()).collect::<Vec<_>>(),
            vec!["real", "also real"]
        );
    }

    #[test]
    fn ignores_front_matter_and_accepts_every_bullet_marker() {
        let raw = "---\nlist:\n  - [ ] not a task\n---\n* [ ] star\n+ [X] plus\n  - [ ] nested\n";
        let tasks = extract_tasks(raw);
        assert_eq!(
            tasks.iter().map(|t| (t.line, t.text.as_str(), t.done)).collect::<Vec<_>>(),
            vec![(5, "star", false), (6, "plus", true), (7, "nested", false)]
        );
    }

    #[test]
    fn a_bare_checkbox_with_no_text_is_not_a_task() {
        assert!(extract_tasks("- [ ]\n- [ ]   \n").is_empty());
    }

    #[test]
    fn keeps_priority_and_due_tokens_for_the_frontend_to_parse() {
        let tasks = extract_tasks("- [ ] ship it ⏫ 📅 2026-09-10\n");
        assert_eq!(tasks[0].text, "ship it ⏫ 📅 2026-09-10");
    }
}
