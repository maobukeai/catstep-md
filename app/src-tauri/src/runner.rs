#[path = "commands.rs"]
mod commands;

#[path = "image_upload.rs"]
mod image_upload;

#[path = "search.rs"]
mod search;

#[path = "set_default.rs"]
mod set_default;

#[path = "convert.rs"]
mod convert;

#[path = "workspace_index.rs"]
mod workspace_index;

// Native file / folder pickers — declared in both lib.rs and runner.rs so the
// binary's compile root resolves `crate::user_pick` the same way the lib does.
#[path = "user_pick.rs"]
mod user_pick;

#[path = "spellcheck.rs"]
mod spellcheck;

// #102 — AI key storage abstraction; declared before ai_proxy which uses it.
#[path = "ai_keystore.rs"]
mod ai_keystore;

#[path = "ai_proxy.rs"]
mod ai_proxy;
#[path = "mcp_client.rs"]
mod mcp_client;

#[path = "pandoc.rs"]
mod pandoc;

#[path = "git_history.rs"]
mod git_history;

// v2.4 inbound HTTP capture endpoint — production-grade, opt-in via Settings.
#[path = "capture_endpoint.rs"]
mod capture_endpoint;

// Quick capture — global hotkey → mini window → Inbox note. Writes through
// capture_endpoint's note builder, so it must be declared alongside it here
// (the binary's real invoke handler lives in this file, not lib.rs).
#[path = "quick_capture.rs"]
mod quick_capture;

// v4.0 — public REST API mirroring the agent_tools surface for non-MCP
// clients. Declared in both lib.rs and runner.rs so the binary's compile
// root resolves `crate::rest_api` the same way the lib does.
#[path = "rest_api.rs"]
mod rest_api;
// v4.0 — BYOK cost meter. Same dual-declaration as rest_api: agent_run
// references `crate::cost_meter::record`, which must resolve in both
// the lib (for tests) and the bin (for live recipe + chat finishes).
#[path = "cost_meter.rs"]
mod cost_meter;

// v2.5 community theme marketplace — see app/src-tauri/src/themes.rs.
#[path = "themes.rs"]
mod themes;

// v2.5 CJK proofread — flags common Chinese typos with one-click fixes.
#[path = "cjk_proofread.rs"]
mod cjk_proofread;

// v2.6 GitHub-backed sync — push/pull a workspace to a user-owned GitHub repo.
#[path = "github_sync.rs"]
mod github_sync;

// v2.6.1 cloud-folder detection + cross-device session restore.
#[path = "cloud_folder.rs"]
mod cloud_folder;

// v2.6.3 workspace-level E2EE.
#[path = "crypto.rs"]
mod crypto;

// S20 — authorized external open. Replaces the WebView's direct
// plugin-opener openPath (opener:allow-open-path was removed from the
// capabilities) with commands that either authorize the path first or
// re-derive it in Rust. Declared here in addition to lib.rs so the
// desktop binary picks it up — see the command_registration_test drift
// guard.
#[path = "open_external.rs"]
mod open_external;

// v2.3 dev WebDriver bridge — debug builds only. Module file itself is
// `#[cfg(debug_assertions)]`-gated, so this `mod` line is too.
#[cfg(debug_assertions)]
#[path = "dev_bridge.rs"]
mod dev_bridge;

#[path = "watcher.rs"]
mod watcher;

// v4.0 Pillar 1 — agent tool registry + run-dir persistence.
#[path = "agent_run.rs"]
mod agent_run;
#[path = "agent_tools.rs"]
mod agent_tools;
// v4.0 — provider pricing table for cost estimates.
#[path = "pricing.rs"]
mod pricing;
// v4.0 Pillar 3 — canonical trace emitter + reader + Tauri wrappers.
#[path = "trace.rs"]
mod trace;
#[path = "agent_trace.rs"]
mod agent_trace;
// v4.0 Pillar 5 — Ollama polish (detect / pull / install-page).
#[path = "ollama.rs"]
mod ollama;
// v4.0 Pillar 4 — MCP federation profile storage.
#[path = "mcp_profiles.rs"]
mod mcp_profiles;
// v4.0 Pillar 2 — Agent Recipes. Declared here in addition to lib.rs so
// the desktop binary (driven from `main.rs` → `runner.rs`) picks them
// up. `commands.rs` and `git_history.rs` reference
// `crate::recipe_runner::*`, which must resolve in both compilation
// roots (the lib AND the bin).
#[path = "recipes.rs"]
mod recipes;
#[path = "recipe_runner.rs"]
mod recipe_runner;
// v4.0 — bundled recipe cookbook (10+ ready-to-edit YAML templates).
#[path = "cookbook.rs"]
mod cookbook;

// v2.4 — integrations panel (CLI status, MCP path, AI-client config
// discovery) + v4.4.5 MCP auto-install (detect_ai_clients / inject_mcp /
// remove_mcp). Was historically only declared in lib.rs (the mobile entry
// point), so the desktop binary's frontend couldn't reach any of the
// commands. Adding the path here too is the same dual-declaration trick
// recipe_runner and rest_api use to live in both compilation roots.
#[path = "integrations.rs"]
mod integrations;

// v2.3 RAG / semantic search. Same dual-declaration pattern — surfaced
// as bug #94 ("Command rag_reindex not found"): the rag::* commands
// were only in lib.rs, so the desktop Settings → Integrations →
// "Re-index now" button always hit a "command not found" wall.
#[path = "rag.rs"]
mod rag;

// v4.1 — About-dialog build-info command. Same dual-declaration gap as
// rag — registered in lib.rs only, missing from the desktop runner,
// so the About panel's build details fell back silently on desktop.
#[path = "app_build.rs"]
mod app_build;

// Focus PiP timer window
#[path = "focus_pip.rs"]
mod focus_pip;

// In-app auto-updater
#[path = "updater.rs"]
mod updater;

// Windows frameless chrome: WM_NCHITTEST → HTMAXBUTTON for Snap Layouts.
#[cfg(target_os = "windows")]
#[path = "win_chrome.rs"]
mod win_chrome;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
#[cfg(not(target_os = "windows"))]
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
#[cfg(target_os = "macos")]
use tauri::menu::{AboutMetadata, PredefinedMenuItem};
use tauri::{Emitter, Manager, RunEvent};

/// Tell macOS AppKit to use the given language for native dialogs
/// (NSSavePanel/NSOpenPanel). Reads from a small preference file so the
/// setting survives across launches without needing Tauri state.
#[cfg(target_os = "macos")]
fn apply_macos_language(lang: &str) {
    use objc2::rc::autoreleasepool;
    use objc2_foundation::{NSArray, NSString, NSUserDefaults};

    let apple_lang = if lang == "zh" { "zh-Hans" } else { "en" };
    autoreleasepool(|_| unsafe {
        let defaults = NSUserDefaults::standardUserDefaults();
        let code = NSString::from_str(apple_lang);
        let arr = NSArray::from_vec(vec![code]);
        defaults.setObject_forKey(Some(&*arr), &*NSString::from_str("AppleLanguages"));
    });
}

#[cfg(not(target_os = "macos"))]
fn apply_macos_language(_lang: &str) {}

fn read_saved_language() -> String {
    // Frontend writes this file whenever the user changes Settings → Language.
    // Read at startup so system dialogs can use the right locale.
    let path = dirs_path();
    std::fs::read_to_string(&path)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| s == "en" || s == "zh")
        .unwrap_or_else(|| "en".to_string())
}

fn dirs_path() -> std::path::PathBuf {
    let p = dirs_home().unwrap_or_else(std::env::temp_dir);
    let catstep_p = p.join(".catstep-language");
    if catstep_p.exists() {
        return catstep_p;
    }
    let solomd_p = p.join(".solomd-language");
    if solomd_p.exists() {
        return solomd_p;
    }
    catstep_p
}

fn dirs_home() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(std::path::PathBuf::from))
}

#[tauri::command]
fn save_language_preference(lang: String) -> Result<(), String> {
    let path = dirs_path();
    std::fs::write(&path, lang.trim()).map_err(|e| e.to_string())
}

/// Set to true by `force_close_window` command after the frontend confirms close.
static FORCE_CLOSE: AtomicBool = AtomicBool::new(false);

/// Frontend calls this after user confirms "Discard & Close".
#[tauri::command]
fn force_close_window(window: tauri::Window) {
    FORCE_CLOSE.store(true, Ordering::Relaxed);
    window.close().ok();
}

/// Localized menu strings. Two languages for now: "en" and "zh".
#[cfg(not(target_os = "windows"))]
struct MenuStrings {
    file: &'static str,
    edit: &'static str,
    view: &'static str,
    help: &'static str,
    new_md: &'static str,
    new_txt: &'static str,
    open_file: &'static str,
    open_folder: &'static str,
    import_docs: &'static str,
    save: &'static str,
    save_as: &'static str,
    print_item: &'static str,
    close_tab: &'static str,
    new_window: &'static str,
    open_external: &'static str,
    toggle_theme: &'static str,
    toggle_sidebar: &'static str,
    toggle_outline: &'static str,
    cycle_view: &'static str,
    // v4.3.0 PR #74 — 3-axis zoom (UI / Editor / Preview).
    ui_zoom_in: &'static str,
    ui_zoom_out: &'static str,
    ui_zoom_reset: &'static str,
    editor_zoom_in: &'static str,
    editor_zoom_out: &'static str,
    editor_zoom_reset: &'static str,
    preview_zoom_in: &'static str,
    preview_zoom_out: &'static str,
    preview_zoom_reset: &'static str,
    palette: &'static str,
    global_search: &'static str,
    settings_menu: &'static str,
    md_help: &'static str,
    about: &'static str,
    /// Only the Linux menu builds an Exit item (#272), so this is dead on
    /// macOS and Windows — where Quit lives in the app menu / Alt+F4.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    exit: &'static str,
}

#[cfg(not(target_os = "windows"))]
fn strings_for(lang: &str) -> MenuStrings {
    if lang == "zh" {
        MenuStrings {
            file: "文件",
            edit: "编辑",
            view: "视图",
            help: "帮助",
            new_md: "新建 Markdown",
            new_txt: "新建纯文本",
            open_file: "打开文件…",
            open_folder: "打开文件夹…",
            import_docs: "导入文档…",
            save: "保存",
            save_as: "另存为…",
            print_item: "打印…",
            close_tab: "关闭标签页",
            new_window: "新建窗口",
            open_external: "用外部编辑器打开",
            toggle_theme: "切换主题",
            toggle_sidebar: "切换文件树",
            toggle_outline: "切换大纲",
            cycle_view: "切换视图模式 (编辑/分栏/预览)",
            ui_zoom_in: "整体界面：放大",
            ui_zoom_out: "整体界面：缩小",
            ui_zoom_reset: "整体界面：复位",
            editor_zoom_in: "编辑器：放大字号",
            editor_zoom_out: "编辑器：缩小字号",
            editor_zoom_reset: "编辑器：复位字号",
            preview_zoom_in: "预览：放大字号",
            preview_zoom_out: "预览：缩小字号",
            preview_zoom_reset: "预览：复位字号",
            palette: "命令面板",
            global_search: "在文件夹中搜索…",
            settings_menu: "设置…",
            md_help: "Markdown 速查",
            about: "关于 猫步 MD",
            exit: "退出",
        }
    } else {
        MenuStrings {
            file: "File",
            edit: "Edit",
            view: "View",
            help: "Help",
            new_md: "New Markdown",
            new_txt: "New Plain Text",
            open_file: "Open File…",
            open_folder: "Open Folder…",
            import_docs: "Import Documents…",
            save: "Save",
            save_as: "Save As…",
            print_item: "Print…",
            close_tab: "Close Tab",
            new_window: "New Window",
            open_external: "Open in External Editor",
            toggle_theme: "Toggle Theme",
            toggle_sidebar: "Toggle File Tree",
            toggle_outline: "Toggle Outline",
            cycle_view: "Cycle Edit/Split/Preview",
            ui_zoom_in: "UI: Zoom In",
            ui_zoom_out: "UI: Zoom Out",
            ui_zoom_reset: "UI: Reset Zoom",
            editor_zoom_in: "Editor: Zoom In",
            editor_zoom_out: "Editor: Zoom Out",
            editor_zoom_reset: "Editor: Reset Zoom",
            preview_zoom_in: "Preview: Zoom In",
            preview_zoom_out: "Preview: Zoom Out",
            preview_zoom_reset: "Preview: Reset Zoom",
            palette: "Command Palette",
            global_search: "Search in Folder…",
            settings_menu: "Settings…",
            md_help: "Markdown Cheatsheet",
            about: "About Catstep MD",
            exit: "Exit",
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn build_app_menu<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    lang: &str,
    // #180 — the user's effective shortcut per menu-item id. A missing entry
    // keeps the built-in accelerator; an entry holding an empty string means
    // the action was rebound or unbound, so the item must carry NO
    // accelerator — otherwise macOS keeps firing the old chord from the menu
    // and "changing" a shortcut would only ever add a second one.
    accels: &std::collections::HashMap<String, String>,
) -> tauri::Result<tauri::menu::Menu<R>> {
    let s = strings_for(lang);
    // Resolve an item's accelerator: user override, else the shipped default.
    macro_rules! accel {
        ($item:expr, $id:expr, $default:expr) => {{
            match accels.get($id).map(String::as_str) {
                Some("") => $item,
                Some(custom) => $item.accelerator(custom),
                None => $item.accelerator($default),
            }
        }};
    }

    let new_md = accel!(MenuItemBuilder::with_id("file.new", s.new_md), "file.new", "CmdOrCtrl+N")
        .build(app)?;
    let new_txt = accel!(MenuItemBuilder::with_id("file.newText", s.new_txt), "file.newText", "CmdOrCtrl+Alt+N")
        .build(app)?;
    let open_file = accel!(MenuItemBuilder::with_id("file.open", s.open_file), "file.open", "CmdOrCtrl+O")
        .build(app)?;
    let open_folder = MenuItemBuilder::with_id("file.openFolder", s.open_folder).build(app)?;
    // Converting a Word/PDF/HTML file has been possible for versions, but only
    // by opening one — there was no entry point that said "import", which is
    // the word people look for.
    let import_docs = accel!(
        MenuItemBuilder::with_id("file.import", s.import_docs),
        "file.import",
        "CmdOrCtrl+Alt+O"
    )
    .build(app)?;
    let save = accel!(MenuItemBuilder::with_id("file.save", s.save), "file.save", "CmdOrCtrl+S")
        .build(app)?;
    let save_as = accel!(MenuItemBuilder::with_id("file.saveAs", s.save_as), "file.saveAs", "CmdOrCtrl+Shift+S")
        .build(app)?;
    let print_item = accel!(MenuItemBuilder::with_id("file.print", s.print_item), "file.print", "CmdOrCtrl+P")
        .build(app)?;
    let close_tab = accel!(MenuItemBuilder::with_id("file.closeTab", s.close_tab), "file.closeTab", "CmdOrCtrl+W")
        .build(app)?;
    let new_window = accel!(MenuItemBuilder::with_id("window.new", s.new_window), "window.new", "CmdOrCtrl+Shift+N")
        .build(app)?;
    let open_external = accel!(MenuItemBuilder::with_id("file.openExternal", s.open_external), "file.openExternal", "CmdOrCtrl+Shift+E")
        .build(app)?;
    // Linux tiling WM has no window X button — needs discoverable Exit in native menu (Ctrl+Q).
    #[cfg(target_os = "linux")]
    let exit_item =
        accel!(MenuItemBuilder::with_id("file.exit", s.exit), "file.exit", "Ctrl+Q").build(app)?;

    #[cfg(target_os = "linux")]
    let file_submenu = SubmenuBuilder::new(app, s.file)
        .item(&new_md)
        .item(&new_txt)
        .separator()
        .item(&open_file)
        .item(&open_folder)
        .item(&import_docs)
        .separator()
        .item(&save)
        .item(&save_as)
        .separator()
        .item(&open_external)
        .separator()
        .item(&print_item)
        .separator()
        .item(&new_window)
        .item(&close_tab)
        .separator()
        .item(&exit_item)
        .build()?;
    #[cfg(not(target_os = "linux"))]
    let file_submenu = SubmenuBuilder::new(app, s.file)
        .item(&new_md)
        .item(&new_txt)
        .separator()
        .item(&open_file)
        .item(&open_folder)
        .item(&import_docs)
        .separator()
        .item(&save)
        .item(&save_as)
        .separator()
        .item(&open_external)
        .separator()
        .item(&print_item)
        .separator()
        .item(&new_window)
        .item(&close_tab)
        .build()?;

    let edit_submenu = SubmenuBuilder::new(app, s.edit)
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let toggle_theme = MenuItemBuilder::with_id("view.toggleTheme", s.toggle_theme).build(app)?;
    let toggle_sidebar = accel!(MenuItemBuilder::with_id("view.toggleFileTree", s.toggle_sidebar), "view.toggleFileTree", "CmdOrCtrl+Shift+L")
        .build(app)?;
    let toggle_outline = accel!(MenuItemBuilder::with_id("view.toggleOutline", s.toggle_outline), "view.toggleOutline", "CmdOrCtrl+Shift+O")
        .build(app)?;
    let cycle_view = accel!(MenuItemBuilder::with_id("view.cycleView", s.cycle_view), "view.cycleView", "CmdOrCtrl+Alt+V")
        .build(app)?;
    // v4.3.0 PR #74 — three independent zoom axes wired through native
    // menu accelerators (more reliable than JS keyboard handlers on macOS,
    // which the WKWebView can sometimes intercept). Action ids are
    // dispatched in App.vue's `dispatchMenuAction`.
    let ui_zoom_in = accel!(MenuItemBuilder::with_id("view.zoomUiIn", s.ui_zoom_in), "view.zoomUiIn", "CmdOrCtrl+=")
        .build(app)?;
    let ui_zoom_out = accel!(MenuItemBuilder::with_id("view.zoomUiOut", s.ui_zoom_out), "view.zoomUiOut", "CmdOrCtrl+-")
        .build(app)?;
    let ui_zoom_reset = accel!(MenuItemBuilder::with_id("view.zoomUiReset", s.ui_zoom_reset), "view.zoomUiReset", "CmdOrCtrl+Alt+0")
        .build(app)?;
    let editor_zoom_in = accel!(MenuItemBuilder::with_id("view.zoomEditorIn", s.editor_zoom_in), "view.zoomEditorIn", "CmdOrCtrl+Shift+=")
        .build(app)?;
    let editor_zoom_out = accel!(MenuItemBuilder::with_id("view.zoomEditorOut", s.editor_zoom_out), "view.zoomEditorOut", "CmdOrCtrl+Shift+-")
        .build(app)?;
    let editor_zoom_reset = accel!(MenuItemBuilder::with_id("view.zoomEditorReset", s.editor_zoom_reset), "view.zoomEditorReset", "CmdOrCtrl+Shift+0")
        .build(app)?;
    let preview_zoom_in = accel!(MenuItemBuilder::with_id("view.zoomPreviewIn", s.preview_zoom_in), "view.zoomPreviewIn", "CmdOrCtrl+Control+=")
        .build(app)?;
    let preview_zoom_out = accel!(MenuItemBuilder::with_id("view.zoomPreviewOut", s.preview_zoom_out), "view.zoomPreviewOut", "CmdOrCtrl+Control+-")
        .build(app)?;
    let preview_zoom_reset = accel!(MenuItemBuilder::with_id("view.zoomPreviewReset", s.preview_zoom_reset), "view.zoomPreviewReset", "CmdOrCtrl+Control+0")
        .build(app)?;
    let palette = accel!(MenuItemBuilder::with_id("palette.open", s.palette), "palette.open", "CmdOrCtrl+Shift+P")
        .build(app)?;
    let global_search = accel!(MenuItemBuilder::with_id("search.global", s.global_search), "search.global", "CmdOrCtrl+Shift+F")
        .build(app)?;
    let settings_item = accel!(MenuItemBuilder::with_id("view.settings", s.settings_menu), "view.settings", "CmdOrCtrl+,")
        .build(app)?;

    let view_submenu = SubmenuBuilder::new(app, s.view)
        .item(&toggle_theme)
        .separator()
        .item(&toggle_sidebar)
        .item(&toggle_outline)
        .item(&cycle_view)
        .separator()
        .item(&ui_zoom_in)
        .item(&ui_zoom_out)
        .item(&ui_zoom_reset)
        .separator()
        .item(&editor_zoom_in)
        .item(&editor_zoom_out)
        .item(&editor_zoom_reset)
        .separator()
        .item(&preview_zoom_in)
        .item(&preview_zoom_out)
        .item(&preview_zoom_reset)
        .separator()
        .item(&palette)
        .item(&global_search)
        .separator()
        .item(&settings_item)
        .build()?;

    let md_help = accel!(MenuItemBuilder::with_id("help.markdown", s.md_help), "help.markdown", "F1")
        .build(app)?;
    let about = MenuItemBuilder::with_id("help.about", s.about).build(app)?;

    let help_submenu = SubmenuBuilder::new(app, s.help)
        .item(&md_help)
        .separator()
        .item(&about)
        .build()?;

    // macOS: the first submenu becomes the "App menu" (titled with the
    // app's process name) and is where users go for About / Settings /
    // Quit by HIG convention. Without this, ⌘Q does nothing and the
    // last menu item visually becomes "Close Tab" (issue #31).
    #[cfg(target_os = "macos")]
    {
        let app_about_meta = AboutMetadata {
            name: Some("猫步 MD (Catstep MD)".into()),
            version: Some(env!("CARGO_PKG_VERSION").into()),
            credits: Some("Made by maobukeai".into()),
            authors: Some(vec!["maobukeai".into()]),
            comments: Some("Silent steps. Fluid thoughts. Just write. 用猫步，写好每一篇 Markdown。".into()),
            website: Some("https://github.com/maobukeai/catstep-md".into()),
            website_label: Some("github.com/maobukeai/catstep-md".into()),
            ..Default::default()
        };
        let app_submenu = SubmenuBuilder::new(app, "猫步 MD")
            .about(Some(app_about_meta))
            .separator()
            .item(&settings_item)
            .separator()
            .item(&PredefinedMenuItem::services(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::hide(app, None)?)
            .item(&PredefinedMenuItem::hide_others(app, None)?)
            .item(&PredefinedMenuItem::show_all(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::quit(app, None)?)
            .build()?;

        let window_submenu = SubmenuBuilder::new(app, if lang == "zh" { "窗口" } else { "Window" })
            .item(&PredefinedMenuItem::minimize(app, None)?)
            .item(&PredefinedMenuItem::maximize(app, None)?)
            .separator()
            .item(&PredefinedMenuItem::close_window(app, None)?)
            .build()?;

        return MenuBuilder::new(app)
            .items(&[
                &app_submenu,
                &file_submenu,
                &edit_submenu,
                &view_submenu,
                &window_submenu,
                &help_submenu,
            ])
            .build();
    }

    #[cfg(not(target_os = "macos"))]
    MenuBuilder::new(app)
        .items(&[&file_submenu, &edit_submenu, &view_submenu, &help_submenu])
        .build()
}

/// Frontend calls this when user changes language in Settings.
/// Windows has no native menu bar (frameless unified title bar — the in-app
/// menu re-renders reactively from the i18n store), so it's a no-op there.
#[tauri::command]
fn set_menu_language(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    set_menu_config(app, lang, std::collections::HashMap::new())
}

/// #180 — rebuild the native menu with the user's shortcut overrides applied.
/// `accels` maps a menu item id to a Tauri accelerator string, or to an empty
/// string to strip the accelerator entirely (the action moved to a chord the
/// webview owns, or the user unbound it).
#[tauri::command]
fn set_menu_config(
    app: tauri::AppHandle,
    lang: String,
    accels: std::collections::HashMap<String, String>,
) -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    {
        let menu = build_app_menu(&app, &lang, &accels).map_err(|e| e.to_string())?;
        app.set_menu(menu).map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    let _ = (app, lang, accels);
    Ok(())
}

/// Cross-platform wrapper so the frontend can report the maximize-button
/// rect unconditionally; only Windows does anything with it.
#[tauri::command]
fn set_max_button_rect(x: f64, y: f64, w: f64, h: f64, scale: f64) {
    #[cfg(target_os = "windows")]
    win_chrome::set_max_button_rect(x, y, w, h, scale);
    #[cfg(not(target_os = "windows"))]
    let _ = (x, y, w, h, scale);
}

pub struct PendingOpen(pub Mutex<Vec<String>>);

/// Command: returns all paths queued by macOS Apple Events / CLI args
/// and clears the buffer. Called by the frontend on mount — this prevents
/// the race where the "opened" event fires before the JS listener exists.
#[tauri::command]
fn drain_pending_opens(state: tauri::State<PendingOpen>) -> Vec<String> {
    let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let paths = std::mem::take(&mut *guard);
    for p in &paths {
        commands::path_guard::approve_from_os_drop(std::path::Path::new(p));
    }
    paths
}

/// One-shot guard so the size/position fit-up only runs once per launch.
/// After the plugin's restore (or the Ready-event fallback) triggers it,
/// further user moves/resizes are left alone.
static MAIN_FIT_DONE: AtomicBool = AtomicBool::new(false);

/// Apply the size + position clamp + show + focus exactly once. Subsequent
/// calls are cheap no-ops via the `MAIN_FIT_DONE` flag.
fn fit_main_window_once(win: &tauri::WebviewWindow) {
    if MAIN_FIT_DONE
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    clamp_window_to_monitor(win);
    let _ = win.show();
    let _ = win.unminimize();
    let _ = win.set_focus();
}

const WINDOW_SIZE_V3_MARKER: &str = "window-size-v3.migrated";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FittedWindowRect {
    pub width: i32,
    pub height: i32,
    pub x: i32,
    pub y: i32,
    pub size_changed: bool,
    pub position_changed: bool,
}

/// Pure monitor-adaptive window layout solver used on startup.
///
/// Computes a comfortable, bounded window rectangle in logical pixels:
/// - Targets a comfortable golden default of `1200×780` (scaling down smoothly
///   to ~84% width × ~86% work-area height on smaller laptop displays, floored
///   at `900×580`).
/// - Resets to `(default_w, default_h)` and centers when:
///   (a) one-time `window-size-v3` migration sees a cached oversized v2 window (`>1280` or `>820`),
///   (b) an abnormally tiny window (`<900` or `<580`) appears on a large display (`>=1280×800`), or
///   (c) an unmaximized window fills or exceeds the current monitor bounds.
/// - Otherwise preserves the user's custom size (clamped to monitor bounds) and
///   recenters only if any edge falls outside the current monitor work area.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_fitted_window_rect(
    cur_w: i32,
    cur_h: i32,
    cur_x: i32,
    cur_y: i32,
    mon_w: i32,
    mon_h: i32,
    mon_x: i32,
    mon_y: i32,
    menu_bar_reserve: i32,
    needs_v3_upgrade: bool,
) -> FittedWindowRect {
    const MIN_W: i32 = 900;
    const MIN_H: i32 = 580;

    let max_w = mon_w.max(MIN_W);
    let max_h = (mon_h - menu_bar_reserve).max(MIN_H);

    let default_w = ((mon_w as f64 * 0.84).round() as i32).clamp(MIN_W, 1200.min(max_w));
    let default_h = ((max_h as f64 * 0.86).round() as i32).clamp(MIN_H, 780.min(max_h));

    let is_legacy_v3_oversized = needs_v3_upgrade && (cur_w > 1280 || cur_h > 820);
    let is_tiny_on_large_screen =
        mon_w >= 1280 && mon_h >= 800 && (cur_w < MIN_W || cur_h < MIN_H);
    let is_exceeding_monitor = cur_w > mon_w || cur_h > max_h;
    let is_fullscreen_oversized = cur_w >= mon_w && cur_h >= max_h;
    let should_reset_to_default = is_legacy_v3_oversized
        || is_tiny_on_large_screen
        || is_exceeding_monitor
        || is_fullscreen_oversized;

    let (new_w, new_h) = if should_reset_to_default {
        (default_w, default_h)
    } else {
        (cur_w.clamp(MIN_W, max_w), cur_h.clamp(MIN_H, max_h))
    };
    let size_changed = new_w != cur_w || new_h != cur_h;

    let position_invalid = cur_x < mon_x
        || cur_x + new_w > mon_x + max_w
        || cur_y < mon_y + menu_bar_reserve
        || cur_y + new_h > mon_y + menu_bar_reserve + max_h;

    let (new_x, new_y) = if should_reset_to_default || size_changed || position_invalid {
        let centered_x = mon_x + (max_w - new_w) / 2;
        let centered_y = mon_y + menu_bar_reserve + (max_h - new_h) / 2;
        (centered_x, centered_y.max(mon_y + menu_bar_reserve))
    } else {
        (cur_x, cur_y)
    };
    let position_changed = new_x != cur_x || new_y != cur_y;

    FittedWindowRect {
        width: new_w,
        height: new_h,
        x: new_x,
        y: new_y,
        size_changed,
        position_changed,
    }
}

/// Re-fit the main window into its current monitor's work area before show.
///
/// Defends against oversize restores, disconnected secondary monitors, tiny
/// legacy/corrupted restores, and performs a one-time `window-size-v3`
/// migration for oversized non-maximized cached windows down to `1200×780`.
///
/// 40px is reserved at the top of the work area for the macOS menu bar.
fn clamp_window_to_monitor(win: &tauri::WebviewWindow) {
    // A maximized or fullscreen window is already sized to the monitor by the
    // OS — clamping it would call set_size(), which un-maximizes and shrinks
    // it. That's the Windows "restores maximized, then shrinks" bug (#56): the
    // window-state plugin restored the maximized state, then this clamp fired
    // on the restore's Resized event and undid it. Leave such windows alone.
    if win.is_maximized().unwrap_or(false) || win.is_fullscreen().unwrap_or(false) {
        return;
    }

    // The macOS global menu bar overlays the top of the screen, so reserve a
    // strip for it. Windows / Linux have no such bar — reserving there made a
    // legitimately near-full-height restored window get shrunk by 40px.
    #[cfg(target_os = "macos")]
    const MENU_BAR_RESERVE: i32 = 40;
    #[cfg(not(target_os = "macos"))]
    const MENU_BAR_RESERVE: i32 = 0;

    let Ok(Some(monitor)) = win.current_monitor() else { return; };
    let scale = monitor.scale_factor();
    let mon_w = (monitor.size().width as f64 / scale).round() as i32;
    let mon_h = (monitor.size().height as f64 / scale).round() as i32;
    let mon_x = (monitor.position().x as f64 / scale).round() as i32;
    let mon_y = (monitor.position().y as f64 / scale).round() as i32;

    let Ok(outer) = win.outer_size() else { return; };
    let cur_w = (outer.width as f64 / scale).round() as i32;
    let cur_h = (outer.height as f64 / scale).round() as i32;

    let Ok(outer_pos) = win.outer_position() else { return; };
    let cur_x = (outer_pos.x as f64 / scale).round() as i32;
    let cur_y = (outer_pos.y as f64 / scale).round() as i32;

    let v3_marker_path = win
        .app_handle()
        .path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(WINDOW_SIZE_V3_MARKER));
    let needs_v3_upgrade = v3_marker_path
        .as_ref()
        .map(|p| !p.exists())
        .unwrap_or(false);

    let fitted = compute_fitted_window_rect(
        cur_w,
        cur_h,
        cur_x,
        cur_y,
        mon_w,
        mon_h,
        mon_x,
        mon_y,
        MENU_BAR_RESERVE,
        needs_v3_upgrade,
    );

    if fitted.size_changed {
        if let Err(e) = win.set_size(tauri::LogicalSize::new(
            fitted.width as u32,
            fitted.height as u32,
        )) {
            tracing::warn!("failed to resize main window during fit: {}", e);
        }
    }

    if fitted.position_changed {
        if let Err(e) = win.set_position(tauri::LogicalPosition::new(fitted.x, fitted.y)) {
            tracing::warn!("failed to reposition main window during fit: {}", e);
        }
    }

    if needs_v3_upgrade {
        if let Some(marker_path) = v3_marker_path {
            if let Some(parent) = marker_path.parent() {
                if let Err(e) = std::fs::create_dir_all(parent) {
                    tracing::warn!(
                        "failed to create config dir for {}: {}",
                        WINDOW_SIZE_V3_MARKER,
                        e
                    );
                }
            }
            if let Err(e) = std::fs::write(&marker_path, b"v3\n") {
                tracing::warn!("failed to write {}: {}", WINDOW_SIZE_V3_MARKER, e);
            }
        }
    }
}

pub fn run_with(initial_file: Option<String>) {
    if let Some(ref file) = initial_file {
        commands::path_guard::approve_from_os_drop(std::path::Path::new(file));
    }
    let pending: Vec<String> = initial_file.into_iter().collect();

    // IMPORTANT: must be called BEFORE NSApplication loads (i.e. before
    // `tauri::Builder::default()` below) so AppKit picks up the locale
    // for all system panels.
    let saved_lang = read_saved_language();
    apply_macos_language(&saved_lang);

    let builder = tauri::Builder::default();

    // #86/#87(1) — single-instance must register BEFORE any other plugin so
    // its handler hooks into the OS' "another instance launching" signal
    // before the rest of the app starts initialising. The second launch
    // reactivates the existing main window and routes any file argument
    // through the existing `solomd://opened-file` channel that App.vue
    // already listens on (used by the OS file association too).
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(
        |app: &tauri::AppHandle, argv: Vec<String>, _cwd: String| {
            use tauri::Emitter;
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            for arg in argv.iter().skip(1) {
                if !arg.is_empty() && !arg.starts_with('-') {
                    commands::path_guard::approve_from_os_drop(std::path::Path::new(arg));
                    let _ = app.emit("solomd://opened-file", arg.clone());
                }
            }
        },
    ));

    // Drag-and-drop on desktop webviews must authorize dropped files/folders
    // across all windows (main and auxiliary) so the path guard accepts them.
    #[cfg(desktop)]
    let builder = builder.on_webview_event(|_webview, event| {
        if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
            for p in paths {
                commands::path_guard::approve_from_os_drop(p);
            }
        }
    });

    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init());

    // v4.3.x — issue #56 reopen: the original fix landed in `lib.rs::run`
    // but `main.rs` calls `runner::run_with` instead, so the StateFlags::all()
    // call there was never reached. The plugin's default StateFlags is
    // `POSITION | SIZE` — missing MAXIMIZED + FULLSCREEN + DECORATIONS,
    // which is why Windows users kept seeing the maximized state forgotten
    // on relaunch. Patch this site (the live one) too.
    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_window_state::Builder::default()
            // NOT ::all(): DECORATIONS must never be restored from disk — the
            // frameless Windows build (decorations:false, unified title bar)
            // would get the native title bar resurrected by state saved from
            // a pre-4.12 decorated install. Decorations are config-owned.
            // FULLSCREEN is also excluded so users aren't trapped in an
            // unprompted fullscreen boot, while MAXIMIZED is preserved (and
            // guarded by `clamp_window_to_monitor`'s early return).
            .with_state_flags(
                tauri_plugin_window_state::StateFlags::all()
                    - tauri_plugin_window_state::StateFlags::DECORATIONS
                    - tauri_plugin_window_state::StateFlags::FULLSCREEN,
            )
            // The quick-capture box is undecorated, fixed-size and always on
            // top by design; restoring a remembered geometry would hand it a
            // stale position on the next launch.
            .with_denylist(&[quick_capture::CAPTURE_LABEL, focus_pip::PIP_LABEL])
            .build(),
    );

    // Quick capture's system-wide hotkey. Registration itself happens later,
    // from the frontend, because the chord is a user setting.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());

    let pending_for_setup = pending.clone();
    let app = builder
        .manage(PendingOpen(Mutex::new(pending)))
        .manage(watcher::WatcherState::new())
        .manage(recipe_runner::RecipesState::new())
        .manage(updater::UpdaterState::new())
        .invoke_handler(tauri::generate_handler![
            commands::read_file,
            commands::read_binary_file,
            commands::write_file,
            commands::write_binary_file,
            commands::print_webview,
            commands::copy_file,
            image_upload::upload_image,
            commands::list_dir,
            commands::fs_create_file,
            commands::fs_create_dir,
            commands::fs_delete,
            commands::fs_dir_exists,
            commands::fs_path_exists,
            commands::fs_rename,
            search::search_in_dir,
            search::search_replace,
            drain_pending_opens,
            force_close_window,
            set_menu_language,
            set_menu_config,
            set_max_button_rect,
            save_language_preference,
            set_default::set_as_default_markdown_editor,
            convert::convert_file_to_markdown,
            workspace_index::workspace_index_init,
            user_pick::pick_user_path,
            workspace_index::workspace_index_files,
            workspace_index::workspace_index_backlinks,
            workspace_index::workspace_index_tags,
            workspace_index::workspace_index_resolve,
            workspace_index::workspace_index_rescan,
            // v4.6 — these were only registered in the dead-code lib.rs::run();
            // the desktop binary uses runner::run_with(), so the F1 property
            // writes + F3 inverse-relationship lookup 404'd at runtime until
            // registered here too. (Same class as the #94 rag::* omission.)
            workspace_index::workspace_index_referenced_by,
            commands::update_frontmatter_property,
            commands::delete_frontmatter_property,
            spellcheck::spellcheck_init,
            spellcheck::spellcheck_check,
            spellcheck::spellcheck_suggest,
            spellcheck::spellcheck_add_to_dict,
            spellcheck::spellcheck_load_user_dict,
            spellcheck::spellcheck_list_dicts,
            spellcheck::spellcheck_dicts_dir,
            ai_proxy::ai_set_key,
            ai_proxy::ai_has_key,
            ai_proxy::ai_clear_key,
            ai_proxy::ai_rewrite,
            ai_proxy::ai_chat,
            ai_proxy::ai_cancel,
            ai_proxy::ai_verify_key,
            ai_proxy::ai_list_models,
            pandoc::pandoc_detect,
            pandoc::pandoc_export,
            git_history::git_workspace_status,
            git_history::git_init_workspace,
            git_history::git_auto_commit,
            git_history::git_file_history,
            git_history::git_file_diff,
            git_history::git_file_at_version,
            git_history::git_rollback_file,
            capture_endpoint::capture_get_state,
            capture_endpoint::capture_set_enabled,
            capture_endpoint::capture_regenerate_token,
            capture_endpoint::capture_set_inbox_folder,
            capture_endpoint::capture_set_workspace,
            quick_capture::quick_capture_open,
            quick_capture::quick_capture_close,
            quick_capture::quick_capture_write,
            quick_capture::quick_capture_set_shortcut,
            rest_api::rest_get_state,
            rest_api::rest_set_enabled,
            rest_api::rest_regenerate_token,
            rest_api::rest_set_allow_write,
            rest_api::rest_set_workspace,
            cost_meter::cost_meter_get,
            cost_meter::cost_meter_reset,
            cost_meter::cost_meter_set_enabled,
            themes::theme_install,
            themes::theme_download_and_install,
            themes::theme_search_github_repos,
            themes::theme_sniff_github_repo,
            themes::theme_uninstall,
            themes::theme_list_installed,
            themes::theme_open_folder,
            themes::theme_open_user_css,
            themes::theme_read_user_css,
            themes::theme_save_wallpaper,
            themes::theme_open_wallpapers_folder,
            cjk_proofread::cjk_proofread,
            github_sync::github_set_token,
            github_sync::github_clear_token,
            github_sync::github_has_token,
            github_sync::github_user,
            github_sync::github_list_repos,
            github_sync::github_create_vault_repo,
            github_sync::github_link_workspace,
            github_sync::github_set_config,
            github_sync::github_unlink_workspace,
            github_sync::github_enable_encryption,
            github_sync::github_sync_status,
            github_sync::github_push,
            github_sync::github_pull,
            github_sync::github_resolve_conflict,
            github_sync::proxy_get,
            github_sync::proxy_set,
            // Gitea sync commands (v5.0)
            github_sync::gitea_set_token,
            github_sync::gitea_clear_token,
            github_sync::gitea_has_token,
            github_sync::gitea_get_url,
            github_sync::gitea_set_url,
            github_sync::gitea_validate_url,
            github_sync::gitea_user,
            github_sync::gitea_list_repos,
            github_sync::gitea_create_vault_repo,
            cloud_folder::cloud_folder_detect,
            cloud_folder::device_id_get_or_create,
            cloud_folder::session_save,
            cloud_folder::session_load,
            cloud_folder::session_list_others,
            crypto::crypto_status,
            crypto::crypto_set_passphrase,
            crypto::crypto_clear_passphrase,
            crypto::crypto_encrypt_for_push,
            crypto::crypto_decrypt_after_pull,
            open_external::open_path_external,
            open_external::open_ai_client_config,
            watcher::watch_file,
            watcher::unwatch_file,
            agent_tools::agent_tool_list_notes,
            agent_tools::agent_tool_list_folders,
            agent_tools::agent_tool_read_note,
            agent_tools::agent_tool_search,
            agent_tools::agent_tool_semantic_search,
            agent_tools::agent_tool_get_backlinks,
            agent_tools::agent_tool_list_tags,
            agent_tools::agent_tool_get_outline,
            agent_tools::agent_tool_autogit_log,
            agent_tools::agent_tool_autogit_diff,
            agent_tools::agent_tool_write_note,
            agent_tools::agent_tool_append_to_note,
            agent_tools::agent_tool_patch_note,
            agent_tools::agent_tool_delete_note,
            agent_tools::agent_tool_restore_note_backup,
            agent_tools::agent_tool_move_note,
            agent_tools::agent_tool_create_folder,
            agent_tools::agent_tool_delete_folder,
            agent_tools::agent_tool_copy_note,
            agent_tools::agent_tool_read_agent_trace,
            agent_tools::agent_list_runs,
            agent_trace::agent_trace_read,
            agent_trace::agent_trace_list,
            agent_trace::agent_trace_replay_from,
            ollama::ollama_detect,
            ollama::ollama_pull,
            ollama::ollama_cancel_pull,
            ollama::open_ollama_install_page,
            mcp_profiles::mcp_profiles_list,
            mcp_profiles::mcp_profiles_save,
            mcp_profiles::mcp_profiles_delete,
            mcp_profiles::mcp_profiles_export_config,
            integrations::cli_status,
            integrations::cli_install,
            integrations::cli_uninstall,
            integrations::mcp_path,
            integrations::mcp_claude_desktop_config_path,
            integrations::detect_ai_clients,
            integrations::inject_mcp,
            integrations::remove_mcp,
            // #94 — desktop was missing rag::* (registered only in lib.rs).
            rag::rag_set_enabled,
            rag::rag_index_status,
            rag::rag_reindex,
            rag::rag_set_embedder,
            rag::rag_search,
            rag::rag_reindex_file,
            mcp_client::mcp_test_server,
            // about-dialog build info (was lib.rs-only too).
            app_build::app_build_info,
            recipe_runner::recipes_list,
            recipe_runner::recipes_get,
            recipe_runner::recipes_save,
            recipe_runner::recipes_delete,
            recipe_runner::recipes_run_now,
            recipe_runner::recipes_pending_runs,
            recipe_runner::recipes_history,
            recipe_runner::recipes_read_trace,
            recipe_runner::recipes_read_run_md,
            recipe_runner::recipes_run_diff,
            recipe_runner::recipes_accept_run,
            recipe_runner::recipes_reject_run,
            cookbook::cookbook_list,
            cookbook::cookbook_get,
            cookbook::cookbook_install,
            focus_pip::pip_timer_open,
            focus_pip::pip_timer_close,
            focus_pip::pip_timer_resize,
            focus_pip::pip_focus_main,
            focus_pip::pip_timer_is_open,
            updater::updater_get_platform_info,
            updater::updater_start_download,
            updater::updater_cancel_download,
            updater::updater_install_and_restart,
        ])
        .on_menu_event(|app_handle, event| {
            // Forward every menu click to the frontend as a single event
            // with the menu item id as payload. App.vue dispatches actions
            // based on this id.
            let id = event.id().0.clone();
            let _ = app_handle.emit("solomd://menu", id);
        })
        .setup(move |app| {
            // Path guard: register the app's own config / data / temp dirs as
            // authorized roots once, before any path-taking command runs. The
            // workspace root is registered separately, when a vault is opened
            // (`workspace_index_init`). See `commands::path_guard`.
            commands::path_guard::prime_app_roots(app.handle());
            for p in &pending_for_setup {
                commands::path_guard::approve_from_os_drop(std::path::Path::new(p));
            }
            // Build initial menu in English — the frontend will call
            // `set_menu_language` on mount to apply the user's saved preference.
            // Windows: no native menu — the frameless window renders its own
            // File/Edit/View/Help menubar inside the unified toolbar row.
            #[cfg(not(target_os = "windows"))]
            {
                let menu = build_app_menu(app.handle(), "en", &std::collections::HashMap::new())?;
                app.set_menu(menu)?;
            }

            // The window-state plugin's restore_state is dispatched via
            // `run_on_main_thread`, so it doesn't fire until AFTER setup
            // returns AND after the run loop has started processing. Hook
            // the main window's first Resized OR Moved event — that's the
            // restore — and clamp at that moment. A second hook in the
            // run-loop event match (`RunEvent::Ready` + 400ms timer) acts
            // as a fallback when there's no saved state to restore.
            if let Some(win) = app.get_webview_window("main") {
                #[cfg(target_os = "windows")]
                if let Ok(icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/icon.png")) {
                    let _ = win.set_icon(icon);
                }

                let win_clone = win.clone();
                win.on_window_event(move |event| {
                    if matches!(
                        event,
                        tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_)
                    ) {
                        fit_main_window_once(&win_clone);
                    }
                });

                // Dragging a file in from Explorer / Finder is the second place
                // the user picks a path, and the OS delivers it here rather than
                // to JS — so it can be trusted to widen the path guard. Without
                // this, dropping an image or a note from outside the vault would
                // be refused by every file command. See `commands::path_guard`.
                #[cfg(not(any(target_os = "android", target_os = "ios")))]
                win.on_window_event(|event| {
                    if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
                        paths, ..
                    }) = event
                    {
                        for p in paths {
                            commands::path_guard::approve_from_os_drop(p);
                        }
                    }
                });
                // Windows frameless chrome: Snap-Layouts hit-testing subclass.
                #[cfg(target_os = "windows")]
                win_chrome::install(&win, app.handle());
            }

            // NOTE: do NOT drain PendingOpen here. The frontend calls
            // `drain_pending_opens` on mount instead, which avoids the
            // race condition where the "opened-file" event fires before
            // the JS listener is ready (happens on macOS cold start).

            // v2.3: in debug builds, start the WebDriver bridge so
            // `solomd-dev-mcp` can drive the live UI from outside.
            // Release builds compile this out entirely.
            #[cfg(debug_assertions)]
            {
                dev_bridge::spawn(app.handle().clone());
            }

            // v4.0 Pillar 2 — start the cron-trigger loop. Sleeps until
            // a `schedule` recipe is due; harmless when no recipes are
            // loaded yet (the loop polls workspace state every minute
            // and recipes are loaded eagerly by `recipes_list`).
            // Skipped in App Store builds (no AI / Agent / Recipe surface).
            if !app_build::IS_APP_STORE {
                recipe_runner::spawn_cron_loop(app.handle().clone());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        match &event {
            // ---- Post-restore window setup ----
            // `RunEvent::Ready` fires after the run loop has started, which
            // means after `tauri-plugin-window-state` has had a chance to
            // process its `run_on_main_thread`-queued restore_state call.
            // Two things we do here that we can't reliably do in `setup`:
            //
            // 1. Clamp the restored window to the current monitor (size +
            //    position). The plugin happily restores a saved 2556×1320
            //    @ x=1207 from a previous multi-monitor session onto a
            //    single 2560-wide monitor, leaving the right edge 1.2k px
            //    off-screen. Always recenter when the saved layout is
            //    invalid for the current monitor; preserve when valid.
            //
            // 2. macOS-only: re-issue show + set_focus so Catstep MD becomes
            //    frontmost. `set_focus` from `setup` fires before NSApp
            //    has finished `applicationDidFinishLaunching` and gets
            //    silently dropped, leaving Catstep MD launched behind the
            //    parent app (Finder / terminal) — the macOS menu bar
            //    keeps showing the previous app's menus until the user
            //    drags Catstep MD's window.
            RunEvent::Ready => {
                // Fallback path: when there's no saved window state for the
                // plugin to restore (fresh install, deleted state file), no
                // Resized/Moved event ever fires from the restore — the
                // setup-time `on_window_event` hook would never trigger and
                // the window would never get shown / focused. Schedule a
                // delayed fit on a background thread; the AtomicBool guard
                // makes it a no-op if the on_window_event hook beat us.
                let app_handle_clone = app_handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    if let Some(win) = app_handle_clone.get_webview_window("main") {
                        fit_main_window_once(&win);
                    }
                });
            }

            // ---- Window close: intercept and ask frontend ----
            // Only the main window gets the unsaved-tabs check. Auxiliary
            // windows (slideshow, "open file in new window" spawns labelled
            // `solomd-window-N` — #103) close directly: their frontend
            // (App.vue's onCloseRequested for aux labels) removes them from
            // the shared windows registry so they don't resurrect next launch.
            // Routing them through the main window's listener would instead
            // shut down the editor.
            RunEvent::WindowEvent {
                event: tauri::WindowEvent::CloseRequested { api, .. },
                label,
                ..
            } => {
                if label != "main" {
                    return; // let the auxiliary window close itself
                }
                if FORCE_CLOSE.load(Ordering::Relaxed) {
                    // Frontend confirmed — let the close proceed.
                    return;
                }
                // Prevent the close and ask the frontend to check unsaved tabs.
                api.prevent_close();
                let _ = app_handle.emit("solomd://close-requested", ());
            }

            // ---- Auxiliary window destroyed ----
            // #103 — when an auxiliary window is fully torn down, tell any
            // window still alive so it can reconcile the shared windows
            // registry. The destroyed window's own `onCloseRequested` handler
            // already unregisters it in the normal path; this event is the
            // backstop for teardowns that bypass CloseRequested, keeping the
            // registry from resurrecting a window the user actually closed.
            RunEvent::WindowEvent {
                event: tauri::WindowEvent::Destroyed,
                label,
                ..
            }
                => {
                    watcher::unwatch_window(app_handle, label);
                    if label != "main" {
                        let _ = app_handle.emit("solomd://window-destroyed", label.clone());
                    }
                }

            // ---- macOS file open via double-click / Finder ----
            #[cfg(target_os = "macos")]
            RunEvent::Opened { urls } => {
                for url in urls {
                    let path = if url.scheme() == "file" {
                        url.to_file_path()
                            .ok()
                            .and_then(|p| p.to_str().map(|s| s.to_string()))
                    } else {
                        Some(url.to_string())
                    };
                    if let Some(p) = path {
                        commands::path_guard::approve_from_os_drop(std::path::Path::new(&p));
                        if let Some(state) = app_handle.try_state::<PendingOpen>() {
                            state.0.lock().unwrap().push(p.clone());
                        }
                        let _ = app_handle.emit("solomd://opened-file", p);
                    }
                }
            }

            _ => {}
        }
    });
}

// Keep `#[cfg(test)]` on the same line as `mod window_fit_tests`: the drift guard in
// `tests/command_registration_test.rs::mounted_modules` treats lines starting with `mod `
// in `runner.rs` as file-backed modules that must also be mounted in `lib.rs`.
#[cfg(test)] mod window_fit_tests {
    use super::{compute_fitted_window_rect, FittedWindowRect};

    #[test]
    fn fresh_install_1080p_keeps_new_default_1200x780() {
        let rect = compute_fitted_window_rect(1200, 780, 360, 150, 1920, 1080, 0, 0, 0, true);
        assert_eq!(
            rect,
            FittedWindowRect {
                width: 1200,
                height: 780,
                x: 360,
                y: 150,
                size_changed: false,
                position_changed: false,
            }
        );
    }

    #[test]
    fn legacy_v3_migration_1080p_shrinks_oversized_1440x900_and_centers() {
        let rect = compute_fitted_window_rect(1440, 900, 100, 80, 1920, 1080, 0, 0, 0, true);
        assert_eq!(rect.width, 1200);
        assert_eq!(rect.height, 780);
        assert_eq!(rect.x, (1920 - 1200) / 2);
        assert_eq!(rect.y, (1080 - 780) / 2);
        assert!(rect.size_changed);
        assert!(rect.position_changed);
    }

    #[test]
    fn fresh_install_and_v3_migration_1440p() {
        let fresh = compute_fitted_window_rect(1200, 780, 680, 330, 2560, 1440, 0, 0, 0, true);
        assert_eq!((fresh.width, fresh.height), (1200, 780));
        assert!(!fresh.size_changed);
        assert!(!fresh.position_changed);

        let migrated = compute_fitted_window_rect(1680, 1020, 50, 50, 2560, 1440, 0, 0, 0, true);
        assert_eq!((migrated.width, migrated.height), (1200, 780));
        assert_eq!(migrated.x, (2560 - 1200) / 2);
        assert_eq!(migrated.y, (1440 - 780) / 2);
        assert!(migrated.size_changed);
        assert!(migrated.position_changed);
    }

    #[test]
    fn fresh_install_and_v3_migration_4k() {
        let fresh = compute_fitted_window_rect(1200, 780, 1320, 690, 3840, 2160, 0, 0, 0, true);
        assert_eq!((fresh.width, fresh.height), (1200, 780));
        assert!(!fresh.size_changed);
        assert!(!fresh.position_changed);

        let migrated = compute_fitted_window_rect(1613, 929, 80, 80, 3840, 2160, 0, 0, 0, true);
        assert_eq!((migrated.width, migrated.height), (1200, 780));
        assert_eq!(migrated.x, (3840 - 1200) / 2);
        assert_eq!(migrated.y, (2160 - 780) / 2);
        assert!(migrated.size_changed);
        assert!(migrated.position_changed);
    }

    #[test]
    fn laptop_1366x768_adapts_oversized_and_preserves_reasonable_custom() {
        // Fresh 1200x780 exceeds 768px height -> fits to 84% x 86% (1147x660) centered.
        let fresh = compute_fitted_window_rect(1200, 780, 0, 0, 1366, 768, 0, 0, 0, true);
        assert_eq!((fresh.width, fresh.height), (1147, 660));
        assert_eq!(fresh.x, (1366 - 1147) / 2);
        assert_eq!(fresh.y, (768 - 660) / 2);
        assert!(fresh.size_changed);
        assert!(fresh.position_changed);

        // Legacy 1440x900 with v3 migration -> also fits to 1147x660 centered.
        let legacy = compute_fitted_window_rect(1440, 900, 20, 20, 1366, 768, 0, 0, 0, true);
        assert_eq!((legacy.width, legacy.height), (1147, 660));
        assert!(legacy.size_changed);

        // Already migrated user chose 960x620 on 1366x768: preserved untouched.
        let custom = compute_fitted_window_rect(960, 620, 100, 60, 1366, 768, 0, 0, 0, false);
        assert_eq!(
            custom,
            FittedWindowRect {
                width: 960,
                height: 620,
                x: 100,
                y: 60,
                size_changed: false,
                position_changed: false,
            }
        );
    }

    #[test]
    fn post_migration_preserves_valid_custom_sizes() {
        // Standard custom size 1320x860 stays untouched after v3 migration.
        let rect = compute_fitted_window_rect(1320, 860, 120, 90, 1920, 1080, 0, 0, 0, false);
        assert_eq!(
            rect,
            FittedWindowRect {
                width: 1320,
                height: 860,
                x: 120,
                y: 90,
                size_changed: false,
                position_changed: false,
            }
        );

        // Intentionally resized 1050x700 after migration is respected (>=900x580).
        let smaller = compute_fitted_window_rect(1050, 700, 200, 100, 1920, 1080, 0, 0, 0, false);
        assert_eq!((smaller.width, smaller.height), (1050, 700));
        assert!(!smaller.size_changed);
        assert!(!smaller.position_changed);
    }

    #[test]
    fn tiny_window_on_large_screen_recovers_to_default() {
        let narrow = compute_fitted_window_rect(800, 700, 100, 100, 1920, 1080, 0, 0, 0, false);
        assert_eq!((narrow.width, narrow.height), (1200, 780));
        assert_eq!(narrow.x, (1920 - 1200) / 2);
        assert_eq!(narrow.y, (1080 - 780) / 2);
        assert!(narrow.size_changed);
        assert!(narrow.position_changed);

        let short = compute_fitted_window_rect(1100, 520, 100, 100, 2560, 1440, 0, 0, 0, false);
        assert_eq!((short.width, short.height), (1200, 780));
        assert!(short.size_changed);
        assert!(short.position_changed);
    }

    #[test]
    fn unmaximized_fullscreen_leftover_scales_to_new_default_1200x780() {
        let fhd = compute_fitted_window_rect(1920, 1080, 0, 0, 1920, 1080, 0, 0, 0, false);
        assert_eq!((fhd.width, fhd.height), (1200, 780));
        assert_eq!(fhd.x, (1920 - 1200) / 2);
        assert_eq!(fhd.y, (1080 - 780) / 2);
        assert!(fhd.size_changed);
        assert!(fhd.position_changed);

        let qhd = compute_fitted_window_rect(2560, 1440, 0, 0, 2560, 1440, 0, 0, 0, false);
        assert_eq!((qhd.width, qhd.height), (1200, 780));
        assert!(qhd.size_changed);
        assert!(qhd.position_changed);
    }

    #[test]
    fn disconnected_secondary_monitor_recenters_preserving_valid_size() {
        // Window saved on a removed right-hand monitor at x=2200 -> recentered on 1920x1080.
        let right_off = compute_fitted_window_rect(1320, 860, 2200, 100, 1920, 1080, 0, 0, 0, false);
        assert_eq!((right_off.width, right_off.height), (1320, 860));
        assert_eq!(right_off.x, (1920 - 1320) / 2);
        assert_eq!(right_off.y, (1080 - 860) / 2);
        assert!(!right_off.size_changed);
        assert!(right_off.position_changed);

        // Non-zero monitor origin (secondary monitor on left at x=-1920).
        let left_mon = compute_fitted_window_rect(1320, 860, -2500, 100, 1920, 1080, -1920, 0, 0, false);
        assert_eq!((left_mon.width, left_mon.height), (1320, 860));
        assert_eq!(left_mon.x, -1920 + (1920 - 1320) / 2);
        assert_eq!(left_mon.y, (1080 - 860) / 2);
        assert!(!left_mon.size_changed);
        assert!(left_mon.position_changed);
    }

    #[test]
    fn macos_menu_bar_reserve_keeps_window_below_40px() {
        // Window tucked under macOS menu bar (cur_y=10 < 40) gets recentered below 40px.
        let tucked = compute_fitted_window_rect(1280, 800, 80, 10, 1440, 900, 0, 0, 40, false);
        assert_eq!((tucked.width, tucked.height), (1280, 800));
        assert!(!tucked.size_changed);
        assert!(tucked.position_changed);
        assert!(tucked.y >= 40);
        assert!(tucked.y + tucked.height <= 900);

        // Legacy v3 migration on 1440x900 macOS display: max_h = 860 -> 1200x740 centered in work area.
        let migrated = compute_fitted_window_rect(1440, 900, 0, 0, 1440, 900, 0, 0, 40, true);
        assert_eq!((migrated.width, migrated.height), (1200, 740));
        assert_eq!(migrated.x, (1440 - 1200) / 2);
        assert_eq!(migrated.y, 40 + (860 - 740) / 2);
        assert!(migrated.size_changed);
        assert!(migrated.position_changed);
    }
}
