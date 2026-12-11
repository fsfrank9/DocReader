//! The Windows and Mac apps: windows, menus, documents handed over by the system, updates.

use crate::{files, update};
use std::sync::Mutex;
use tauri::menu::{AboutMetadataBuilder, Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

/// Documents the system asked us to open, waiting for a window to pick them up.
#[derive(Default)]
struct PendingFiles(Mutex<Vec<String>>);

#[tauri::command]
fn take_opened_files(state: tauri::State<PendingFiles>) -> Vec<String> {
    std::mem::take(&mut *state.0.lock().unwrap())
}

#[tauri::command]
fn new_window(app: AppHandle) -> Result<(), String> {
    open_window(&app).map(|_| ()).map_err(|e| e.to_string())
}

fn open_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let windows = app.webview_windows();
    let mut n = windows.len() + 1;
    while windows.contains_key(&format!("leaf-{n}")) {
        n += 1;
    }
    let mut builder = WebviewWindowBuilder::new(app, format!("leaf-{n}"), WebviewUrl::App("index.html".into()))
        .title("纸间 · Leaf")
        .inner_size(1280.0, 860.0)
        .min_inner_size(380.0, 520.0);
    if let Some(position) = target_window(app).and_then(|w| w.outer_position().ok()) {
        let scale = target_window(app).and_then(|w| w.scale_factor().ok()).unwrap_or(1.0);
        builder = builder.position(position.x as f64 / scale + 32.0, position.y as f64 / scale + 32.0);
    }
    builder.build()
}

/// The window that should receive a newly opened document: the focused one, else any.
fn target_window(app: &AppHandle) -> Option<WebviewWindow> {
    let windows = app.webview_windows();
    windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.values().next())
        .cloned()
}

fn notify(app: &AppHandle, window: &WebviewWindow, event: &str, payload: String) {
    let _ = app.emit_to(EventTarget::webview_window(window.label()), event, payload);
}

/// Queues documents and tells a window to collect them. A window that is still loading
/// collects them itself when it starts, so nothing is lost at launch.
fn open_documents(app: &AppHandle, paths: Vec<String>) {
    let paths: Vec<String> = paths.into_iter().filter(|p| files::is_supported(p)).collect();
    if paths.is_empty() {
        return;
    }
    app.state::<PendingFiles>().0.lock().unwrap().extend(paths);
    match target_window(app) {
        Some(window) => {
            let _ = window.unminimize();
            let _ = window.set_focus();
            notify(app, &window, "leaf://open-files", String::new());
        }
        // macOS keeps running with no window; open one and it collects the queue.
        None => {
            let _ = open_window(app);
        }
    }
}

/// File paths among process arguments (Windows and Linux pass the chosen file this way).
fn paths_from_args(args: &[String], cwd: Option<&str>) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| match cwd {
            Some(cwd) if std::path::Path::new(arg).is_relative() => {
                std::path::Path::new(cwd).join(arg).to_string_lossy().into_owned()
            }
            _ => arg.clone(),
        })
        .filter(|p| std::path::Path::new(p).is_file())
        .collect()
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let open = MenuItemBuilder::with_id("open", "打开…").accelerator("CmdOrCtrl+O").build(app)?;
    let folder = MenuItemBuilder::with_id("open-folder", "添加文件夹…").accelerator("CmdOrCtrl+Shift+O").build(app)?;
    let window = MenuItemBuilder::with_id("new-window", "新建窗口").accelerator("CmdOrCtrl+Shift+N").build(app)?;
    let updates = MenuItemBuilder::with_id("check-update", "检查更新…").build(app)?;
    let package = MenuItemBuilder::with_id("update-package", "用更新包升级…").build(app)?;

    let file = SubmenuBuilder::new(app, "文件")
        .items(&[&open, &folder])
        .separator()
        .item(&window)
        .separator()
        .item(&PredefinedMenuItem::close_window(app, Some("关闭窗口"))?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "显示")
        .item(&PredefinedMenuItem::fullscreen(app, Some("全屏"))?)
        .build()?;

    let menu = MenuBuilder::new(app);
    let menu = if cfg!(target_os = "macos") {
        let about = AboutMetadataBuilder::new()
            .name(Some("纸间 · Leaf"))
            .version(Some(app.package_info().version.to_string()))
            .build();
        let leaf = SubmenuBuilder::new(app, "纸间 Leaf")
            .about(Some(about))
            .items(&[&updates, &package])
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?;
        let windows = SubmenuBuilder::new(app, "窗口").minimize().maximize().build()?;
        menu.items(&[&leaf, &file, &edit, &view, &windows])
    } else {
        let help = SubmenuBuilder::new(app, "帮助").items(&[&updates, &package]).build()?;
        menu.items(&[&file, &edit, &view, &help])
    };
    menu.build()
}

pub fn run() {
    let mut updater = tauri_plugin_updater::Builder::new();
    // Release builds receive the public half of the update signing key; other builds leave
    // online and package updates switched off.
    if let Some(pubkey) = option_env!("LEAF_UPDATER_PUBKEY").map(str::trim).filter(|k| !k.is_empty()) {
        updater = updater.pubkey(pubkey);
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            let paths = paths_from_args(&args, Some(&cwd));
            if paths.is_empty() {
                if let Some(window) = target_window(app) {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            } else {
                open_documents(app, paths);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(updater.build())
        .manage(PendingFiles::default())
        .invoke_handler(tauri::generate_handler![
            take_opened_files,
            new_window,
            files::read_document,
            files::stat_document,
            files::write_document,
            files::list_folder,
            update::update_status,
            update::check_update,
            update::install_update,
            update::install_update_package,
        ])
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            app.state::<PendingFiles>().0.lock().unwrap().extend(paths_from_args(&args, None));
            let handle = app.handle().clone();
            app.set_menu(build_menu(&handle)?)?;
            app.on_menu_event(|app, event| match event.id().as_ref() {
                "new-window" => {
                    let _ = open_window(app);
                }
                id => {
                    if let Some(window) = target_window(app) {
                        notify(app, &window, "leaf://menu", id.to_string());
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while starting 纸间 Leaf");

    app.run(|app, event| {
        // macOS hands over documents chosen in Finder (double-click, Open With) as an event.
        #[cfg(target_os = "macos")]
        match &event {
            tauri::RunEvent::Opened { urls } => {
                let paths = urls
                    .iter()
                    .filter_map(|url| url.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                open_documents(app, paths);
            }
            tauri::RunEvent::Reopen { has_visible_windows: false, .. } => {
                let _ = open_window(app);
            }
            _ => {}
        }
        let _ = (app, event);
    });
}
