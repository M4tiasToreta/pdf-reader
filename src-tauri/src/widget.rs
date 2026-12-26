//! The desktop widget: a small window showing the current book.
//!
//! It is the same program started with `--widget`, as a process of its own, so
//! it stays on the desktop while the reader is closed.
//!
//! Its window is owned by the desktop's own window. That keeps it visible when
//! Win+D brings the desktop forward.

use crate::db::Result;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    process::Command,
    ptr::null,
    thread::{sleep, spawn},
    time::Duration,
};
use tauri::{App, LogicalSize, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows_sys::{
    w,
    Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindow, SetWindowLongPtrW, GWLP_HWNDPARENT, GW_OWNER},
};

const WIDTH: f64 = 340.0;

/// Makes the desktop's window the owner of the widget's, if it isn't already.
fn attach_to_desktop(window: &WebviewWindow) {
    let Ok(handle) = window.hwnd() else { return };
    // SAFETY: plain calls on our own window's handle, with a valid class name.
    unsafe {
        let desktop = FindWindowW(w!("Progman"), null());
        if !desktop.is_null() && GetWindow(handle.0 as _, GW_OWNER) != desktop {
            SetWindowLongPtrW(handle.0 as _, GWLP_HWNDPARENT, desktop as isize);
        }
    }
}

/// Attaches now, and again whenever Explorer has restarted with a new desktop.
fn stay_on_desktop(window: &WebviewWindow) {
    attach_to_desktop(window);
    let window = window.clone();
    spawn(move || loop {
        sleep(Duration::from_secs(5));
        let target = window.clone();
        if window.run_on_main_thread(move || attach_to_desktop(&target)).is_err() {
            break;
        }
    });
}

/// Where the widget's position is remembered.
pub struct PositionFile(pub PathBuf);

#[derive(Serialize, Deserialize)]
struct Position {
    x: i32,
    y: i32,
}

pub fn create(app: &App, file: &PositionFile) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, "widget", WebviewUrl::default())
        .title("PDF Reader widget")
        .inner_size(WIDTH, 148.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .skip_taskbar(true)
        .always_on_bottom(true)
        .focused(false)
        .visible(false)
        .build()?;

    let saved = fs::read_to_string(&file.0).ok().and_then(|s| serde_json::from_str::<Position>(&s).ok());
    // A saved spot may be on a monitor that is no longer connected.
    let on_screen = |p: &Position| {
        window.available_monitors().is_ok_and(|all| {
            all.iter().any(|m| {
                let (at, size) = (m.position(), m.size());
                (at.x..at.x + size.width as i32 - 40).contains(&p.x) && (at.y..at.y + size.height as i32 - 40).contains(&p.y)
            })
        })
    };
    match saved.filter(on_screen) {
        Some(p) => window.set_position(PhysicalPosition::new(p.x, p.y))?,
        None => {
            if let Some(m) = window.primary_monitor()? {
                let margin = (24.0 * m.scale_factor()) as i32;
                let width = window.outer_size()?.width as i32;
                window.set_position(PhysicalPosition::new(
                    m.position().x + m.size().width as i32 - width - margin,
                    m.position().y + margin,
                ))?;
            }
        }
    }
    stay_on_desktop(&window);
    window.show()
}

/// Sizes the widget to its content, keeping all of it on the screen.
#[tauri::command(async)]
pub fn fit_widget(window: WebviewWindow, height: f64) -> Result<()> {
    let fit = || -> tauri::Result<()> {
        window.set_size(LogicalSize::new(WIDTH, height.clamp(60.0, 600.0)))?;
        if let Some(monitor) = window.current_monitor()? {
            let (area, at, size) = (monitor.work_area(), window.outer_position()?, window.outer_size()?);
            let lowest = area.position.y + area.size.height as i32 - size.height as i32;
            if at.y > lowest {
                window.set_position(PhysicalPosition::new(at.x, lowest))?;
            }
        }
        Ok(())
    };
    fit().map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn save_widget_position(window: WebviewWindow, file: State<PositionFile>) -> Result<()> {
    let at = window.outer_position().map_err(|e| e.to_string())?;
    let json = serde_json::to_string(&Position { x: at.x, y: at.y }).map_err(|e| e.to_string())?;
    fs::write(&file.0, json).map_err(|e| e.to_string())
}

fn start(args: &[String]) -> Result<()> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Command::new(exe).args(args).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Puts the widget on the desktop. Does nothing if it is already there.
#[tauri::command(async)]
pub fn show_widget() -> Result<()> {
    start(&["--widget".into()])
}

/// Opens the reader, or brings it forward if it is running, at a book if given.
#[tauri::command(async)]
pub fn open_in_reader(id: Option<i64>) -> Result<()> {
    match id {
        Some(id) => start(&["--open".into(), id.to_string()]),
        None => start(&[]),
    }
}
