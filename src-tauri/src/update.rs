//! Updates come from two places, both checked against the same signing key:
//! the newest GitHub release online, or an update package (leaf-update-*.zip) the user picked.
//! A package holds a latest.json and the signed installer it names.

use serde::Serialize;
use std::io::Read;
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    enabled: bool,
    version: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

fn enabled(app: &AppHandle) -> bool {
    app.updater_builder().build().is_ok_and(|_| {
        // The pubkey is only present in builds made by the release workflow.
        option_env!("LEAF_UPDATER_PUBKEY").is_some_and(|k| !k.trim().is_empty())
    })
}

fn disabled() -> String {
    "这个版本没有开启更新。请从 GitHub Releases 下载新的安装包。".into()
}

fn readable(error: tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error::*;
    match error {
        Reqwest(_) | Network(_) | ReleaseNotFound => "连不上 GitHub，请检查网络后再试，或用更新包升级。".into(),
        Minisign(_) | SignatureUtf8(_) | MissingSignedVersion | SignedVersionMismatch { .. } => {
            "更新包的签名对不上，已停止安装。请从纸间的 GitHub Releases 重新下载。".into()
        }
        TargetNotFound(_) | TargetsNotFound(_) => "这个更新包里没有适合这台电脑的版本。".into(),
        other => format!("更新没有完成：{other}"),
    }
}

fn describe(update: &Update) -> UpdateInfo {
    UpdateInfo { version: update.version.clone(), notes: update.body.clone() }
}

#[tauri::command]
pub fn update_status(app: AppHandle) -> UpdateStatus {
    UpdateStatus { enabled: enabled(&app), version: app.package_info().version.to_string() }
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    if !enabled(&app) {
        return Err(disabled());
    }
    let updater = app.updater().map_err(readable)?;
    Ok(updater.check().await.map_err(readable)?.as_ref().map(describe))
}

/// Downloads, verifies and installs the newest release, then restarts into it.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    if !enabled(&app) {
        return Err(disabled());
    }
    let update = app.updater().map_err(readable)?.check().await.map_err(readable)?;
    let Some(update) = update else {
        return Err("已经是最新版本。".into());
    };
    update.download_and_install(|_, _| {}, || {}).await.map_err(readable)?;
    app.restart();
}

/// Installs from a leaf-update-*.zip without going online.
#[tauri::command]
pub async fn install_update_package(app: AppHandle, path: String) -> Result<(), String> {
    if !enabled(&app) {
        return Err(disabled());
    }
    let file = std::fs::File::open(&path).map_err(|e| format!("打不开更新包：{e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| "这不是纸间的更新包。".to_string())?;
    let manifest: serde_json::Value = {
        let entry = archive.by_name("latest.json").map_err(|_| "这不是纸间的更新包。".to_string())?;
        serde_json::from_reader(entry).map_err(|_| "更新包里的版本信息损坏了。".to_string())?
    };
    let update = app
        .updater()
        .map_err(readable)?
        .restore_update(manifest)
        .map_err(readable)?
        .ok_or("更新包里的版本不比现在新，不需要升级。")?;
    // The manifest's URL ends with the file name of the installer stored in the package.
    let name = update
        .download_url
        .path_segments()
        .and_then(|mut s| s.next_back())
        .and_then(|n| crate::files::percent_decode(n).ok())
        .ok_or("更新包里的版本信息损坏了。")?;
    let mut bytes = Vec::new();
    archive
        .by_name(&name)
        .map_err(|_| "更新包里缺少这台电脑需要的安装文件。".to_string())?
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取更新包失败：{e}"))?;
    // `install` checks the signature and signed version before touching anything.
    update.install(&bytes).map_err(readable)?;
    app.restart();
}
