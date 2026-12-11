#[cfg(target_os = "android")]
mod android;
#[cfg(desktop)]
mod desktop;
#[cfg_attr(mobile, allow(dead_code))]
mod files;
#[cfg(desktop)]
mod update;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    desktop::run();
    #[cfg(target_os = "android")]
    android::run();
}
