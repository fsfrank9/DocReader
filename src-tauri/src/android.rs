//! The Android app. Documents live behind the system's content addresses, so reading, saving,
//! picking and updates go through LeafPlugin.kt (src-tauri/gen/android); the commands here keep
//! the same names and shapes as the desktop ones, so the reader uses one bridge for both.

use crate::files;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{AppHandle, Manager, State, Wry};

/// Where the app looks for the newest Android release; the desktop apps each have a file of their own.
const UPDATE_ENDPOINT: &str = "https://github.com/fsfrank9/DocReader/releases/latest/download/latest-android.json";

struct Native(PluginHandle<Wry>);

fn plugin() -> TauriPlugin<Wry> {
    Builder::new("leaf")
        .setup(|app, api| {
            let handle = api.register_android_plugin("io.github.fsfrank9.leaf", "LeafPlugin")?;
            app.manage(Native(handle));
            Ok(())
        })
        .build()
}

async fn native<T: serde::de::DeserializeOwned>(state: &State<'_, Native>, command: &str, args: Value) -> Result<T, String> {
    state.0.run_mobile_plugin_async(command, args).await.map_err(|e| match e {
        tauri::plugin::mobile::PluginInvokeError::InvokeRejected(rejected) => {
            rejected.message.unwrap_or_else(|| "操作没有完成".into())
        }
        other => other.to_string(),
    })
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileInfo {
    path: String,
    name: String,
    size: u64,
    modified: u64,
}

#[derive(Deserialize)]
struct Described {
    name: String,
    size: u64,
    modified: u64,
}

/// A document handed over by another app or chosen in the picker: opened in place (`path`),
/// or a `copy` in the cache when the app can't keep access to the original.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    #[serde(skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    copy: Option<String>,
    #[serde(default)]
    name: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    modified: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Deserialize)]
struct OpenedList {
    files: Vec<Opened>,
}

fn is_content(path: &str) -> bool {
    path.starts_with("content:")
}

#[tauri::command]
async fn take_opened_files(state: State<'_, Native>) -> Result<Vec<Opened>, String> {
    Ok(native::<OpenedList>(&state, "takeOpened", json!({})).await?.files)
}

#[tauri::command]
async fn pick_documents(state: State<'_, Native>) -> Result<Vec<Opened>, String> {
    Ok(native::<OpenedList>(&state, "pickDocuments", json!({})).await?.files)
}

#[tauri::command]
async fn choose_save_location(state: State<'_, Native>, name: String) -> Result<Option<String>, String> {
    #[derive(Deserialize)]
    struct Chosen {
        path: Option<String>,
    }
    Ok(native::<Chosen>(&state, "chooseSaveLocation", json!({ "name": name })).await?.path)
}

#[tauri::command]
async fn stat_document(state: State<'_, Native>, path: String) -> Result<FileInfo, String> {
    if !is_content(&path) {
        return Err("纸间只打开支持的文档格式".into());
    }
    let found: Described = native(&state, "stat", json!({ "path": path })).await?;
    Ok(FileInfo { path, name: found.name, size: found.size, modified: found.modified })
}

/// Reads a document, or a copy handed over earlier (a file in the app's cache, read once and removed).
#[tauri::command]
async fn read_document(app: AppHandle, state: State<'_, Native>, path: String) -> Result<Response, String> {
    #[derive(Deserialize)]
    struct Cached {
        file: String,
    }
    let file = if is_content(&path) {
        native::<Cached>(&state, "readToCache", json!({ "path": path })).await?.file
    } else {
        // Only the copies LeafPlugin.kt puts in cache/opened.
        let opened = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("opened");
        let inside = std::fs::canonicalize(&path)
            .ok()
            .zip(std::fs::canonicalize(&opened).ok())
            .is_some_and(|(file, folder)| file.starts_with(folder));
        if !inside {
            return Err("纸间只打开支持的文档格式".into());
        }
        path
    };
    let bytes = std::fs::read(&file).map_err(|e| format!("读取文档失败：{e}"));
    let _ = std::fs::remove_file(&file);
    bytes.map(Response::new)
}

/// Saves the request body over the document named in the `path` header.
#[tauri::command]
async fn write_document(app: AppHandle, state: State<'_, Native>, request: Request<'_>) -> Result<FileInfo, String> {
    let header = request.headers().get("path").and_then(|v| v.to_str().ok()).ok_or("缺少保存位置")?;
    let path = files::percent_decode(header)?;
    if !is_content(&path) {
        return Err("保存位置无效".into());
    }
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("保存内容格式不对".into());
    };
    let folder = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("saving");
    std::fs::create_dir_all(&folder).map_err(|e| format!("没有存好：{e}"))?;
    let source = folder.join(format!("{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos()));
    std::fs::write(&source, bytes).map_err(|e| format!("没有存好：{e}"))?;
    let saved: Result<Described, String> =
        native(&state, "writeFromCache", json!({ "path": path, "source": source.to_string_lossy() })).await;
    let _ = std::fs::remove_file(&source);
    let saved = saved?;
    Ok(FileInfo { path, name: saved.name, size: saved.size, modified: saved.modified })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateStatus {
    enabled: bool,
    version: String,
}

/// Updates are on in builds made by the release workflow, which signs the app with the key
/// that every later version must carry.
fn updates_enabled() -> bool {
    option_env!("LEAF_UPDATER_PUBKEY").is_some_and(|k| !k.trim().is_empty())
}

#[tauri::command]
fn update_status(app: AppHandle) -> UpdateStatus {
    UpdateStatus { enabled: updates_enabled(), version: app.package_info().version.to_string() }
}

#[tauri::command]
async fn check_update(state: State<'_, Native>) -> Result<Option<Value>, String> {
    if !updates_enabled() {
        return Err("这个版本没有开启更新。请从 GitHub Releases 下载新的安装包。".into());
    }
    #[derive(Deserialize)]
    struct Checked {
        update: Option<Value>,
    }
    Ok(native::<Checked>(&state, "checkUpdate", json!({ "endpoint": UPDATE_ENDPOINT })).await?.update)
}

/// Downloads the newest version and opens the system installer for it.
#[tauri::command]
async fn install_update(state: State<'_, Native>) -> Result<(), String> {
    if !updates_enabled() {
        return Err("这个版本没有开启更新。请从 GitHub Releases 下载新的安装包。".into());
    }
    native::<Value>(&state, "installUpdate", json!({ "endpoint": UPDATE_ENDPOINT })).await.map(|_| ())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(plugin())
        .invoke_handler(tauri::generate_handler![
            take_opened_files,
            pick_documents,
            choose_save_location,
            stat_document,
            read_document,
            write_document,
            update_status,
            check_update,
            install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while starting 纸间 Leaf");
}
