mod db;
mod startup;
mod widget;

use db::{Book, Db, OpenBook, Position, Result, Word};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    Emitter, Manager, State,
};

/// The database, or why it couldn't be opened: every command then reports that.
struct Library(Result<Mutex<Db>>);

impl Library {
    fn db(&self) -> Result<MutexGuard<'_, Db>> {
        let db = self.0.as_ref().map_err(Clone::clone)?;
        Ok(db.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

// Commands are marked `async` so they run off the window's thread: hashing a
// large textbook must not freeze the interface.

#[tauri::command(async)]
fn list_books(lib: State<Library>) -> Result<Vec<Book>> {
    lib.db()?.list()
}

#[tauri::command(async)]
fn import_book(lib: State<Library>, path: String) -> Result<Book> {
    let (hash, size) = db::fingerprint(Path::new(&path))?;
    lib.db()?.import(&path, &hash, size)
}

#[tauri::command(async)]
fn relocate_book(lib: State<Library>, id: i64, path: String) -> Result<()> {
    let (hash, _) = db::fingerprint(Path::new(&path))?;
    lib.db()?.relocate(id, &path, &hash)
}

/// The PDF was saved again, for example with annotations: keep the progress.
#[tauri::command(async)]
fn accept_changed_file(lib: State<Library>, id: i64) -> Result<()> {
    let path = lib.db()?.path(id)?;
    let (hash, size) = db::fingerprint(&path)?;
    lib.db()?.accept_changed(id, &hash, size)
}

/// "ok", "missing", or "changed" if the file is not the one that was imported.
#[tauri::command(async)]
fn check_file(lib: State<Library>, id: i64) -> Result<&'static str> {
    let book = lib.db()?.book(id)?;
    Ok(match std::fs::metadata(&book.path) {
        Err(_) => "missing",
        Ok(m) if m.len() as i64 != book.size => "changed",
        Ok(_) => "ok",
    })
}

#[tauri::command(async)]
fn open_book(lib: State<Library>, id: i64) -> Result<OpenBook> {
    lib.db()?.open_book(id)
}

/// Part of a book's PDF. Reading in pieces keeps big books quick to open.
#[tauri::command(async)]
fn read_range(lib: State<Library>, id: i64, begin: u64, end: u64) -> Result<Response> {
    let path = lib.db()?.path(id)?;
    let read = || -> std::io::Result<Vec<u8>> {
        let mut file = File::open(&path)?;
        file.seek(SeekFrom::Start(begin))?;
        let mut bytes = Vec::new();
        file.take(end.saturating_sub(begin)).read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    read().map(Response::new).map_err(|e| format!("Can't read the PDF: {e}"))
}

#[tauri::command(async)]
fn save_position(lib: State<Library>, id: i64, position: Position) -> Result<()> {
    lib.db()?.save_position(id, &position)
}

#[tauri::command(async)]
fn set_page_count(lib: State<Library>, id: i64, count: i64) -> Result<()> {
    lib.db()?.set_page_count(id, count)
}

#[tauri::command(async)]
fn set_details(lib: State<Library>, id: i64, title: String, author: String) -> Result<()> {
    lib.db()?.set_details(id, &title, &author)
}

#[tauri::command(async)]
fn set_kind(lib: State<Library>, id: i64, kind: String) -> Result<()> {
    lib.db()?.set_kind(id, &kind)
}

/// The image arrives as the raw request body, with the book's id in a header.
#[tauri::command(async)]
fn set_cover(lib: State<Library>, request: Request) -> Result<()> {
    let id = request
        .headers()
        .get("book-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or("missing book-id")?;
    match request.body() {
        InvokeBody::Raw(image) => lib.db()?.set_cover(id, image),
        _ => Err("expected image bytes".into()),
    }
}

#[tauri::command(async)]
fn get_cover(lib: State<Library>, id: i64) -> Result<Response> {
    lib.db()?.cover(id).map(Response::new)
}

#[tauri::command(async)]
fn mark_read(lib: State<Library>, id: i64, pages: Vec<i64>, read: bool) -> Result<()> {
    lib.db()?.mark_read(id, &pages, read)
}

#[tauri::command(async)]
fn set_bookmark(lib: State<Library>, id: i64, page: i64, on: bool) -> Result<()> {
    lib.db()?.set_bookmark(id, page, on)
}

#[tauri::command(async)]
fn set_underlines(lib: State<Library>, id: i64, page: i64, words: Vec<Word>, on: bool) -> Result<()> {
    lib.db()?.set_underlines(id, page, &words, on)
}

#[tauri::command(async)]
fn save_note(lib: State<Library>, id: i64, page: i64, body: String) -> Result<()> {
    lib.db()?.save_note(id, page, &body)
}

#[tauri::command(async)]
fn set_widget_books(lib: State<Library>, ids: Vec<i64>) -> Result<()> {
    lib.db()?.set_widget_books(&ids)
}

#[tauri::command(async)]
fn remove_book(lib: State<Library>, id: i64) -> Result<()> {
    lib.db()?.remove(id)
}

/// The book asked for with `--open` when the app was started.
struct StartupBook(Mutex<Option<i64>>);

#[tauri::command]
fn startup_book(book: State<StartupBook>) -> Option<i64> {
    book.0.lock().unwrap_or_else(|e| e.into_inner()).take()
}

fn requested_book(args: &[String]) -> Option<i64> {
    let at = args.iter().position(|a| a == "--open")?;
    args.get(at + 1)?.parse().ok()
}

/// %LOCALAPPDATA%\PdfReader, or PDF_READER_DATA_DIR if set (used for testing).
fn data_dir(app: &tauri::App) -> std::result::Result<PathBuf, Box<dyn std::error::Error>> {
    Ok(match std::env::var_os("PDF_READER_DATA_DIR") {
        Some(dir) => dir.into(),
        None => app.path().local_data_dir()?.join("PdfReader"),
    })
}

/// True while developing or testing, which must never touch the real app.
fn is_dev() -> bool {
    cfg!(debug_assertions) || std::env::var_os("PDF_READER_DATA_DIR").is_some()
}

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let is_widget = args.iter().any(|a| a == "--widget");

    let mut context = tauri::generate_context!();
    let config = context.config_mut();
    // The identifier decides what counts as "already running". The widget and
    // the reader run side by side, and testing must not reach the real app.
    if is_widget {
        config.identifier.push_str(".widget");
        config.app.windows.clear();
    }
    if is_dev() {
        config.identifier.push_str(".dev");
    }

    tauri::Builder::default()
        // Must come first: a second start hands over its request and exits.
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
                if let Some(id) = requested_book(&args) {
                    let _ = window.emit("open-book", id);
                }
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let dir = data_dir(app)?;
            std::fs::create_dir_all(&dir)?;
            let file = dir.join("library.db");
            let db = Db::open(&file).map_err(|e| {
                format!(
                    "Your library couldn't be opened: {e}. Nothing was changed. It is stored at {}, and \
                     library.backup.db in the same folder is a copy from the last successful start.",
                    file.display()
                )
            });
            if let (Ok(db), false) = (&db, is_widget) {
                // Taken on start, when the database has just been checked.
                if let Err(e) = db.backup(&dir.join("library.backup.db")) {
                    eprintln!("backup failed: {e}");
                }
            }
            app.manage(Library(db.map(Mutex::new)));
            app.manage(StartupBook(Mutex::new(requested_book(&args))));
            let position = widget::PositionFile(dir.join("widget.json"));
            if is_widget {
                widget::create(app, &position)?;
            }
            app.manage(position);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_books, import_book, relocate_book, accept_changed_file, check_file, open_book, read_range,
            save_position, set_page_count, set_details, set_kind, set_cover, get_cover,
            mark_read, set_bookmark, set_underlines, save_note, remove_book, startup_book,
            set_widget_books, startup::get_startup, startup::set_startup,
            widget::fit_widget, widget::save_widget_position, widget::show_widget, widget::open_in_reader
        ])
        .run(context)
        .expect("the app failed to start");
}

#[cfg(test)]
mod tests {
    use super::requested_book;

    #[test]
    fn reads_the_requested_book() {
        let args = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(requested_book(&args(&["app.exe", "--open", "7"])), Some(7));
        assert_eq!(requested_book(&args(&["app.exe", "--open"])), None);
        assert_eq!(requested_book(&args(&["app.exe", "--open", "x"])), None);
        assert_eq!(requested_book(&args(&["app.exe"])), None);
    }
}
