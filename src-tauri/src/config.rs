//! Persistente Konfiguration (Profil, Einstellungen, Freunde, Verlauf) als
//! eine JSON-Datei im App-Config-Ordner. Schreiben atomar (tmp + rename),
//! kaputte Dateien werden als `.bak` gesichert statt überschrieben.

use serde_json::Value;
use std::fs;
use std::path::PathBuf;

pub const IDENTIFIER: &str = "io.github.emre.screenclean";

pub fn path() -> PathBuf {
    crate::dev_dir()
        .unwrap_or_else(|| dirs::config_dir().unwrap_or_else(|| PathBuf::from(".")).join(IDENTIFIER))
        .join("config.json")
}

pub fn read() -> Value {
    let p = path();
    let Ok(text) = fs::read_to_string(&p) else { return Value::Null };
    match serde_json::from_str(&text) {
        Ok(v) => v,
        Err(_) => {
            let _ = fs::rename(&p, p.with_extension("json.bak"));
            Value::Null
        }
    }
}

#[tauri::command]
pub fn config_load() -> Value {
    read()
}

#[tauri::command]
pub fn config_save(value: Value) -> Result<(), String> {
    if !value.is_object() {
        return Err("Konfiguration muss ein Objekt sein".into());
    }
    let p = path();
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(&value).map_err(|e| e.to_string())?;
    write_private(&tmp, text.as_bytes()).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

/// Die Datei enthält den privaten Geräteschlüssel: unter Unix nur für den Besitzer
/// lesbar. Unter Windows schützt der Profilordner (%APPDATA%) vor anderen Konten.
fn write_private(p: &std::path::Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut o = fs::OpenOptions::new();
    o.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let _ = fs::remove_file(p);
        o.mode(0o600);
    }
    let mut f = o.open(p)?;
    f.write_all(data)?;
    f.sync_all()
}
