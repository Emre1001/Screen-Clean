/// Jeder Befehl braucht eine Freigabe in `capabilities/`: das Overlay darf nur zuhören.
const COMMANDS: &[&str] = &[
    "config_load",
    "config_save",
    "input_send",
    "input_enable",
    "input_target",
    "input_check",
    "discovery_set",
    "discovery_status",
    "sys_info",
    "list_monitors",
    "overlay_show",
    "overlay_hide",
    "open_url",
    "notify",
    "autostart_set",
    "autostart_get",
    "set_close_to_tray",
    "tray_status",
    "restart",
    "quit",
    "app_ready",
    "log_write",
    "log_open",
    "update_check",
    "update_install",
    "tray_labels",
    "web_start",
    "clip_read",
    "clip_write",
    "keys_grab",
];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("tauri build");
}
