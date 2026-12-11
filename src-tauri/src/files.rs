use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::ipc::{InvokeBody, Request, Response};

/// Keep in step with SUPPORTED_EXTENSIONS in src/lib/parse.js.
pub const EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "mdown", "pdf", "html", "htm", "docx", "json", "csv", "tsv", "log", "text", "epub",
    "xlsx", "pptx", "rtf",
];

const FOLDER_DEPTH: usize = 4;
const FOLDER_LIMIT: usize = 1000;

pub fn is_supported(path: impl AsRef<Path>) -> bool {
    path.as_ref()
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    path: String,
    name: String,
    size: u64,
    modified: u64,
}

fn info(path: &Path) -> Result<FileInfo, String> {
    let meta = fs::metadata(path).map_err(|e| message(path, e))?;
    if !meta.is_file() {
        return Err(format!("{} 不是文件", path.display()));
    }
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64);
    Ok(FileInfo {
        path: path.to_string_lossy().into_owned(),
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        size: meta.len(),
        modified,
    })
}

fn message(path: &Path, error: std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::NotFound => format!("找不到文件：{}，可能已被移动或删除", path.display()),
        std::io::ErrorKind::PermissionDenied => format!("没有权限访问：{}", path.display()),
        _ => format!("{}：{error}", path.display()),
    }
}

fn document_path(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    if !path.is_absolute() || !is_supported(&path) {
        return Err("纸间只打开支持的文档格式".into());
    }
    Ok(path)
}

#[tauri::command]
pub fn stat_document(path: String) -> Result<FileInfo, String> {
    info(&document_path(&path)?)
}

#[tauri::command]
pub async fn read_document(path: String) -> Result<Response, String> {
    let path = document_path(&path)?;
    fs::read(&path).map(Response::new).map_err(|e| message(&path, e))
}

/// Writes the request body to the file named in the `path` header, replacing it in one step so
/// an interrupted save never leaves half a document behind.
#[tauri::command]
pub async fn write_document(request: Request<'_>) -> Result<FileInfo, String> {
    let header = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("缺少保存位置")?;
    let decoded = percent_decode(header)?;
    let path = document_path(&decoded)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("保存内容格式不对".into());
    };
    let directory = path.parent().ok_or("保存位置无效")?;
    let temp = directory.join(format!(
        ".{}.leaf-{}",
        path.file_name().unwrap_or_default().to_string_lossy(),
        std::process::id()
    ));
    let written = fs::File::create(&temp)
        .and_then(|mut file| {
            file.write_all(bytes)?;
            file.sync_all()
        })
        .and_then(|_| fs::rename(&temp, &path));
    if let Err(error) = written {
        let _ = fs::remove_file(&temp);
        return Err(message(&path, error));
    }
    info(&path)
}

/// Supported documents in a folder and its subfolders, skipping hidden and tool folders.
#[tauri::command]
pub async fn list_folder(path: String) -> Result<Vec<FileInfo>, String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err(format!("找不到文件夹：{path}"));
    }
    let mut found = Vec::new();
    let mut queue = vec![(root, 0)];
    while let Some((dir, depth)) = queue.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            let entry_path = entry.path();
            match entry.file_type() {
                Ok(kind) if kind.is_dir() && depth < FOLDER_DEPTH => queue.push((entry_path, depth + 1)),
                Ok(kind) if kind.is_file() && is_supported(&entry_path) => {
                    if let Ok(file) = info(&entry_path) {
                        found.push(file);
                    }
                    if found.len() >= FOLDER_LIMIT {
                        return Ok(found);
                    }
                }
                _ => {}
            }
        }
    }
    Ok(found)
}

pub fn percent_decode(value: &str) -> Result<String, String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|_| "保存位置无效")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "保存位置无效")?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "保存位置无效".into())
}
