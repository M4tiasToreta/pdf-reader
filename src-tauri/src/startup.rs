//! Opening with Windows, through the current user's `Run` registry key.

use crate::db::Result;
use serde::{Deserialize, Serialize};
use std::io::ErrorKind;
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

const WIDGET: &str = "PDF Reader widget";
const READER: &str = "PDF Reader";

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Startup {
    widget: bool,
    reader: bool,
}

fn key() -> std::io::Result<RegKey> {
    let path = if crate::is_dev() {
        r"Software\PdfReader\DevRun"
    } else {
        r"Software\Microsoft\Windows\CurrentVersion\Run"
    };
    RegKey::predef(HKEY_CURRENT_USER).create_subkey(path).map(|(key, _)| key)
}

fn set(key: &RegKey, name: &str, on: bool, args: &str) -> std::io::Result<()> {
    if on {
        let exe = std::env::current_exe()?;
        return key.set_value(name, &format!("\"{}\"{args}", exe.display()));
    }
    match key.delete_value(name) {
        Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[tauri::command(async)]
pub fn get_startup() -> Result<Startup> {
    let key = key().map_err(|e| e.to_string())?;
    let on = |name| key.get_raw_value(name).is_ok();
    Ok(Startup { widget: on(WIDGET), reader: on(READER) })
}

#[tauri::command(async)]
pub fn set_startup(startup: Startup) -> Result<()> {
    key()
        .and_then(|key| {
            set(&key, WIDGET, startup.widget, " --widget")?;
            set(&key, READER, startup.reader, "")
        })
        .map_err(|e| format!("Couldn't change what opens with Windows: {e}"))
}
