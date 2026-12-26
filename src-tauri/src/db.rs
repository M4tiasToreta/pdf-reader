//! Everything the app remembers, in one SQLite file.
//!
//! Covers are blobs; progress, bookmarks and notes are ordinary columns.

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub type Result<T> = std::result::Result<T, String>;

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Version 1. Never edit this: later versions are added as migrations below.
const SCHEMA: &str = "
BEGIN;
CREATE TABLE books (
    id             INTEGER PRIMARY KEY,
    hash           TEXT NOT NULL UNIQUE,  -- SHA-256 of the file, so renames and moves don't matter
    path           TEXT NOT NULL,
    size           INTEGER NOT NULL,
    title          TEXT NOT NULL,
    author         TEXT NOT NULL DEFAULT '',
    kind           TEXT NOT NULL DEFAULT 'academic' CHECK (kind IN ('academic', 'fiction')),
    theme          TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light', 'sepia', 'dark')),
    page_count     INTEGER NOT NULL DEFAULT 0,
    current_page   INTEGER NOT NULL DEFAULT 1,
    scroll         REAL NOT NULL DEFAULT 0,  -- how far down the page, 0 to 1
    zoom           TEXT NOT NULL DEFAULT 'fit-page',
    two_page       INTEGER NOT NULL DEFAULT 0,
    added_at       INTEGER NOT NULL,
    last_opened_at INTEGER,
    cover          BLOB
);
CREATE TABLE pages_read (
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    page    INTEGER NOT NULL,
    read_at INTEGER NOT NULL,
    PRIMARY KEY (book_id, page)
) WITHOUT ROWID;
CREATE TABLE bookmarks (
    book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    page       INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (book_id, page)
) WITHOUT ROWID;
CREATE TABLE notes (
    book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    page       INTEGER NOT NULL,
    body       TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (book_id, page)
) WITHOUT ROWID;
PRAGMA user_version = 1;
COMMIT;
";

/// Version 2 adds underlined words, as character positions in the page's text.
/// The word itself is kept too, so it can be found again if positions shift.
const ADD_UNDERLINES: &str = "
BEGIN;
CREATE TABLE underlines (
    book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    page       INTEGER NOT NULL,
    start_char INTEGER NOT NULL,
    end_char   INTEGER NOT NULL,
    word       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (book_id, page, start_char)
) WITHOUT ROWID;
PRAGMA user_version = 2;
COMMIT;
";

/// Version 3 lets books be picked for the desktop widget.
const ADD_WIDGET_CHOICE: &str = "
BEGIN;
ALTER TABLE books ADD COLUMN in_widget INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version = 3;
COMMIT;
";

const MIGRATIONS: [&str; 3] = [SCHEMA, ADD_UNDERLINES, ADD_WIDGET_CHOICE];

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Book {
    pub id: i64,
    pub path: String,
    pub size: i64,
    pub title: String,
    pub author: String,
    pub kind: String,
    pub theme: String,
    pub page_count: i64,
    pub current_page: i64,
    pub scroll: f64,
    pub zoom: String,
    pub two_page: bool,
    pub last_opened_at: Option<i64>,
    pub read_count: i64,
    pub has_cover: bool,
    pub in_widget: bool,
}

#[derive(Serialize, Debug)]
pub struct Note {
    pub page: i64,
    pub body: String,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
pub struct Word {
    pub start: i64,
    pub end: i64,
    pub word: String,
}

#[derive(Serialize, Debug)]
pub struct Underline {
    pub page: i64,
    #[serde(flatten)]
    pub word: Word,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OpenBook {
    pub book: Book,
    pub pages_read: Vec<i64>,
    pub bookmarks: Vec<i64>,
    pub notes: Vec<Note>,
    pub underlines: Vec<Underline>,
}

/// Where you are in a book, and how you like to view it.
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Position {
    pub page: i64,
    pub scroll: f64,
    pub zoom: String,
    pub two_page: bool,
    pub theme: String,
}

const BOOK_COLUMNS: &str = "SELECT id, path, size, title, author, kind, theme, page_count,
    current_page, scroll, zoom, two_page, last_opened_at,
    (SELECT count(*) FROM pages_read WHERE book_id = books.id), cover IS NOT NULL, in_widget FROM books";

fn book_from(row: &Row) -> rusqlite::Result<Book> {
    Ok(Book {
        id: row.get(0)?,
        path: row.get(1)?,
        size: row.get(2)?,
        title: row.get(3)?,
        author: row.get(4)?,
        kind: row.get(5)?,
        theme: row.get(6)?,
        page_count: row.get(7)?,
        current_page: row.get(8)?,
        scroll: row.get(9)?,
        zoom: row.get(10)?,
        two_page: row.get(11)?,
        last_opened_at: row.get(12)?,
        read_count: row.get(13)?,
        has_cover: row.get(14)?,
        in_widget: row.get(15)?,
    })
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// SHA-256 and size of a file, after checking that it is a PDF.
pub fn fingerprint(path: &Path) -> Result<(String, i64)> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek};

    let mut file = fs::File::open(path).map_err(|e| format!("Can't open the file: {e}"))?;
    let mut head = Vec::new();
    // The PDF header is allowed to sit anywhere in the first 1024 bytes.
    (&mut file).take(1024).read_to_end(&mut head).map_err(text)?;
    if !head.windows(5).any(|w| w == b"%PDF-") {
        return Err("This file isn't a PDF.".into());
    }
    file.rewind().map_err(text)?;
    let mut hasher = Sha256::new();
    let size = io::copy(&mut file, &mut hasher).map_err(text)?;
    Ok((format!("{:x}", hasher.finalize()), size as i64))
}

pub struct Db {
    conn: Connection,
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path).map_err(text)?;
        conn.busy_timeout(Duration::from_secs(5)).map_err(text)?;
        // The default rollback journal with FULL sync keeps everything in one
        // file that can simply be copied, and survives a power cut.
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;")
            .map_err(text)?;
        let check: String = conn
            .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))
            .map_err(text)?;
        if check != "ok" {
            return Err(format!("the database is damaged ({check})"));
        }
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(text)?;
        let db = Self { conn };
        let pending = usize::try_from(version)
            .ok()
            .and_then(|v| MIGRATIONS.get(v..))
            .ok_or_else(|| format!("the database was made by a newer version of the app (format {version})"))?;
        if version > 0 && !pending.is_empty() {
            // Keep the library as it was before upgrading it.
            db.backup(&path.with_extension(format!("v{version}.db")))?;
        }
        for step in pending {
            db.conn.execute_batch(step).map_err(text)?;
        }
        Ok(db)
    }

    /// Writes a complete copy next to the target, then swaps it in, so a
    /// failed backup never destroys the previous one.
    pub fn backup(&self, target: &Path) -> Result<()> {
        let partial = target.with_extension("partial");
        let _ = fs::remove_file(&partial);
        self.conn
            .execute("VACUUM INTO ?1", [partial.to_string_lossy()])
            .map_err(text)?;
        fs::rename(&partial, target).map_err(text)
    }

    /// Runs a statement about one book, failing if there is no such book.
    fn change(&self, sql: &str, args: impl rusqlite::Params) -> Result<()> {
        match self.conn.execute(sql, args).map_err(text)? {
            0 => Err("That book is no longer in the library.".into()),
            _ => Ok(()),
        }
    }

    /// Adds a book. If the same content is already known, only its location is updated.
    pub fn import(&self, path: &str, hash: &str, size: i64) -> Result<Book> {
        let title = Path::new(path)
            .file_stem()
            .map_or_else(|| path.to_string(), |s| s.to_string_lossy().into_owned());
        self.conn
            .execute(
                "INSERT INTO books (hash, path, size, title, added_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT (hash) DO UPDATE SET path = excluded.path",
                params![hash, path, size, title, now()],
            )
            .map_err(text)?;
        self.conn
            .query_row(&format!("{BOOK_COLUMNS} WHERE hash = ?1"), [hash], book_from)
            .map_err(text)
    }

    pub fn list(&self) -> Result<Vec<Book>> {
        let sql = format!("{BOOK_COLUMNS} ORDER BY coalesce(last_opened_at, added_at) DESC, id DESC");
        let mut stmt = self.conn.prepare(&sql).map_err(text)?;
        let books = stmt.query_map([], book_from).map_err(text)?;
        books.collect::<rusqlite::Result<_>>().map_err(text)
    }

    pub fn book(&self, id: i64) -> Result<Book> {
        self.conn
            .query_row(&format!("{BOOK_COLUMNS} WHERE id = ?1"), [id], book_from)
            .optional()
            .map_err(text)?
            .ok_or_else(|| "That book is no longer in the library.".into())
    }

    pub fn path(&self, id: i64) -> Result<PathBuf> {
        Ok(PathBuf::from(self.book(id)?.path))
    }

    /// Points a book at a new location, only if the file has the same content.
    pub fn relocate(&self, id: i64, path: &str, hash: &str) -> Result<()> {
        let changed = self
            .conn
            .execute("UPDATE books SET path = ?2 WHERE id = ?1 AND hash = ?3", params![id, path, hash])
            .map_err(text)?;
        if changed == 0 {
            return Err("That is a different PDF from the one you were reading.".into());
        }
        Ok(())
    }

    /// Adopts new content for a book whose file was modified in place.
    pub fn accept_changed(&self, id: i64, hash: &str, size: i64) -> Result<()> {
        let taken: bool = self
            .conn
            .query_row("SELECT EXISTS (SELECT 1 FROM books WHERE hash = ?1 AND id <> ?2)", params![hash, id], |r| r.get(0))
            .map_err(text)?;
        if taken {
            return Err("This version of the PDF is already in your library as a separate book.".into());
        }
        self.change("UPDATE books SET hash = ?2, size = ?3 WHERE id = ?1", params![id, hash, size])
    }

    pub fn open_book(&self, id: i64) -> Result<OpenBook> {
        self.change("UPDATE books SET last_opened_at = ?2 WHERE id = ?1", params![id, now()])?;
        let pages = |table: &str| -> Result<Vec<i64>> {
            let mut stmt = self
                .conn
                .prepare(&format!("SELECT page FROM {table} WHERE book_id = ?1 ORDER BY page"))
                .map_err(text)?;
            let rows = stmt.query_map([id], |r| r.get(0)).map_err(text)?;
            rows.collect::<rusqlite::Result<_>>().map_err(text)
        };
        let mut stmt = self
            .conn
            .prepare("SELECT page, body FROM notes WHERE book_id = ?1 ORDER BY page")
            .map_err(text)?;
        let notes = stmt
            .query_map([id], |r| Ok(Note { page: r.get(0)?, body: r.get(1)? }))
            .map_err(text)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text)?;
        let mut stmt = self
            .conn
            .prepare("SELECT page, start_char, end_char, word FROM underlines WHERE book_id = ?1 ORDER BY page, start_char")
            .map_err(text)?;
        let underlines = stmt
            .query_map([id], |r| {
                Ok(Underline { page: r.get(0)?, word: Word { start: r.get(1)?, end: r.get(2)?, word: r.get(3)? } })
            })
            .map_err(text)?
            .collect::<rusqlite::Result<_>>()
            .map_err(text)?;
        Ok(OpenBook {
            book: self.book(id)?,
            pages_read: pages("pages_read")?,
            bookmarks: pages("bookmarks")?,
            notes,
            underlines,
        })
    }

    pub fn save_position(&self, id: i64, p: &Position) -> Result<()> {
        self.change(
            "UPDATE books SET current_page = ?2, scroll = ?3, zoom = ?4, two_page = ?5, theme = ?6 WHERE id = ?1",
            params![id, p.page, p.scroll, p.zoom, p.two_page, p.theme],
        )
    }

    pub fn set_page_count(&self, id: i64, count: i64) -> Result<()> {
        self.change("UPDATE books SET page_count = ?2 WHERE id = ?1", params![id, count])
    }

    pub fn set_details(&self, id: i64, title: &str, author: &str) -> Result<()> {
        if title.trim().is_empty() {
            return Err("A book needs a title.".into());
        }
        self.change(
            "UPDATE books SET title = ?2, author = ?3 WHERE id = ?1",
            params![id, title.trim(), author.trim()],
        )
    }

    /// Switching kind also picks the theme that suits it; it can be changed afterwards.
    pub fn set_kind(&self, id: i64, kind: &str) -> Result<()> {
        let theme = if kind == "fiction" { "sepia" } else { "light" };
        self.change(
            "UPDATE books SET kind = ?2, theme = ?3 WHERE id = ?1",
            params![id, kind, theme],
        )
    }

    /// The books picked for the widget. With none, the widget decides by itself.
    pub fn set_widget_books(&mut self, ids: &[i64]) -> Result<()> {
        let tx = self.conn.transaction().map_err(text)?;
        tx.execute("UPDATE books SET in_widget = 0", []).map_err(text)?;
        for id in ids {
            tx.execute("UPDATE books SET in_widget = 1 WHERE id = ?1", [id]).map_err(text)?;
        }
        tx.commit().map_err(text)
    }

    pub fn set_cover(&self, id: i64, image: &[u8]) -> Result<()> {
        self.change("UPDATE books SET cover = ?2 WHERE id = ?1", params![id, image])
    }

    pub fn cover(&self, id: i64) -> Result<Vec<u8>> {
        self.conn
            .query_row("SELECT cover FROM books WHERE id = ?1", [id], |r| r.get::<_, Option<Vec<u8>>>(0))
            .optional()
            .map_err(text)?
            .flatten()
            .ok_or_else(|| "No cover.".into())
    }

    pub fn mark_read(&mut self, id: i64, pages: &[i64], read: bool) -> Result<()> {
        let tx = self.conn.transaction().map_err(text)?;
        for page in pages {
            if read {
                tx.execute(
                    "INSERT INTO pages_read VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING",
                    params![id, page, now()],
                )
            } else {
                tx.execute("DELETE FROM pages_read WHERE book_id = ?1 AND page = ?2", params![id, page])
            }
            .map_err(text)?;
        }
        tx.commit().map_err(text)
    }

    pub fn set_underlines(&mut self, id: i64, page: i64, words: &[Word], on: bool) -> Result<()> {
        let tx = self.conn.transaction().map_err(text)?;
        for w in words {
            if on {
                tx.execute(
                    "INSERT INTO underlines VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT DO NOTHING",
                    params![id, page, w.start, w.end, w.word, now()],
                )
            } else {
                tx.execute(
                    "DELETE FROM underlines WHERE book_id = ?1 AND page = ?2 AND start_char = ?3",
                    params![id, page, w.start],
                )
            }
            .map_err(text)?;
        }
        tx.commit().map_err(text)
    }

    pub fn set_bookmark(&self, id: i64, page: i64, on: bool) -> Result<()> {
        if on {
            self.conn.execute(
                "INSERT INTO bookmarks VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING",
                params![id, page, now()],
            )
        } else {
            self.conn
                .execute("DELETE FROM bookmarks WHERE book_id = ?1 AND page = ?2", params![id, page])
        }
        .map(|_| ())
        .map_err(text)
    }

    /// An empty note is a deleted note.
    pub fn save_note(&self, id: i64, page: i64, body: &str) -> Result<()> {
        if body.trim().is_empty() {
            self.conn
                .execute("DELETE FROM notes WHERE book_id = ?1 AND page = ?2", params![id, page])
        } else {
            self.conn.execute(
                "INSERT INTO notes VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at",
                params![id, page, body, now()],
            )
        }
        .map(|_| ())
        .map_err(text)
    }

    /// Forgets a book and its progress. The PDF itself is never touched.
    pub fn remove(&self, id: i64) -> Result<()> {
        self.change("DELETE FROM books WHERE id = ?1", [id])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh folder for one test, removed when the test ends.
    struct Folder(PathBuf);
    impl Folder {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("pdf-reader-test-{}-{name}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn file(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn position(page: i64) -> Position {
        Position { page, scroll: 0.4, zoom: "1.5".into(), two_page: true, theme: "dark".into() }
    }

    #[test]
    fn progress_survives_a_restart() {
        let dir = Folder::new("restart");
        let file = dir.file("library.db");
        let id = {
            let mut db = Db::open(&file).unwrap();
            let id = db.import("C:/books/Topology.pdf", "h1", 10).unwrap().id;
            db.save_position(id, &position(42)).unwrap();
            db.mark_read(id, &[40, 41, 42], true).unwrap();
            db.mark_read(id, &[41], false).unwrap();
            db.set_bookmark(id, 7, true).unwrap();
            db.save_note(id, 7, "Definição de compacto").unwrap();
            db.set_cover(id, &[0xff, 0xd8, 0x00]).unwrap();
            id
        };
        let db = Db::open(&file).unwrap();
        let open = db.open_book(id).unwrap();
        assert_eq!(open.book.title, "Topology");
        assert_eq!((open.book.current_page, open.book.scroll), (42, 0.4));
        assert_eq!((open.book.zoom.as_str(), open.book.two_page), ("1.5", true));
        assert_eq!(open.book.theme, "dark");
        assert_eq!(open.pages_read, [40, 42]);
        assert_eq!(open.book.read_count, 2);
        assert_eq!(open.bookmarks, [7]);
        assert_eq!(open.notes[0].body, "Definição de compacto");
        assert_eq!(db.cover(id).unwrap(), [0xff, 0xd8, 0x00]);
    }

    #[test]
    fn a_moved_book_keeps_its_place() {
        let dir = Folder::new("moved");
        let db = Db::open(&dir.file("library.db")).unwrap();
        let book = db.import("C:/a/old.pdf", "same", 10).unwrap();
        db.save_position(book.id, &position(9)).unwrap();
        let again = db.import("D:/b/new.pdf", "same", 10).unwrap();
        assert_eq!((again.id, again.current_page), (book.id, 9));
        assert_eq!(again.path, "D:/b/new.pdf");
        assert_eq!(db.list().unwrap().len(), 1);
        assert!(db.relocate(book.id, "D:/other.pdf", "different").is_err());
        assert_eq!(db.book(book.id).unwrap().path, "D:/b/new.pdf");
    }

    #[test]
    fn a_resaved_pdf_keeps_its_place() {
        let dir = Folder::new("resaved");
        let db = Db::open(&dir.file("library.db")).unwrap();
        let id = db.import("a.pdf", "v1", 10).unwrap().id;
        let other = db.import("b.pdf", "v2", 20).unwrap().id;
        db.save_position(id, &position(5)).unwrap();
        assert!(db.accept_changed(id, "v2", 20).is_err());
        db.remove(other).unwrap();
        db.accept_changed(id, "v2", 20).unwrap();
        let book = db.book(id).unwrap();
        assert_eq!((book.size, book.current_page), (20, 5));
    }

    #[test]
    fn removing_a_book_forgets_its_data() {
        let dir = Folder::new("remove");
        let mut db = Db::open(&dir.file("library.db")).unwrap();
        let id = db.import("a.pdf", "h", 1).unwrap().id;
        db.mark_read(id, &[1], true).unwrap();
        db.save_note(id, 1, "x").unwrap();
        db.save_note(id, 1, "  ").unwrap();
        assert!(db.open_book(id).unwrap().notes.is_empty());
        db.remove(id).unwrap();
        let left: i64 = db.conn.query_row("SELECT count(*) FROM pages_read", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
        assert!(db.open_book(id).is_err());
    }

    #[test]
    fn underlines_are_kept_and_erased() {
        let dir = Folder::new("underlines");
        let mut db = Db::open(&dir.file("library.db")).unwrap();
        let id = db.import("a.pdf", "h", 1).unwrap().id;
        let word = |start, end, w: &str| Word { start, end, word: w.into() };
        let words = [word(0, 5, "every"), word(6, 10, "open")];
        db.set_underlines(id, 3, &words, true).unwrap();
        db.set_underlines(id, 3, &words, true).unwrap(); // harmless twice
        db.set_underlines(id, 3, &words[..1], false).unwrap();
        let kept = db.open_book(id).unwrap().underlines;
        assert_eq!(kept.len(), 1);
        assert_eq!((kept[0].page, &kept[0].word), (3, &words[1]));
        db.remove(id).unwrap();
        let left: i64 = db.conn.query_row("SELECT count(*) FROM underlines", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn upgrading_an_old_library_keeps_everything() {
        let dir = Folder::new("upgrade");
        let file = dir.file("library.db");
        let old = Connection::open(&file).unwrap();
        old.execute_batch(SCHEMA).unwrap();
        old.execute_batch(
            "INSERT INTO books (id, hash, path, size, title, added_at, current_page) VALUES (1, 'h', 'a.pdf', 1, 'A', 0, 42);
             INSERT INTO pages_read VALUES (1, 41, 0); INSERT INTO notes VALUES (1, 41, 'nota', 0);",
        )
        .unwrap();
        drop(old);
        let mut db = Db::open(&file).unwrap();
        db.set_underlines(1, 1, &[Word { start: 0, end: 1, word: "a".into() }], true).unwrap();
        let open = db.open_book(1).unwrap();
        assert_eq!((open.book.current_page, open.pages_read, open.notes[0].body.as_str()), (42, vec![41], "nota"));
        // The copy is still in the old format, with the same content.
        let copy = Connection::open(dir.file("library.v1.db")).unwrap();
        let (version, page): (i64, i64) = copy
            .query_row("SELECT (SELECT user_version FROM pragma_user_version), current_page FROM books", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!((version, page), (1, 42));
    }

    #[test]
    fn several_books_keep_separate_progress() {
        let dir = Folder::new("several");
        let mut db = Db::open(&dir.file("library.db")).unwrap();
        let ids: Vec<i64> = (1..=5).map(|n| db.import(&format!("{n}.pdf"), &format!("h{n}"), 1).unwrap().id).collect();
        for (n, &id) in (1..).zip(&ids) {
            db.save_position(id, &position(n * 10)).unwrap();
            db.mark_read(id, &(1..=n).collect::<Vec<_>>(), true).unwrap();
            db.save_note(id, 1, &format!("nota {n}")).unwrap();
        }
        for (n, &id) in (1..).zip(&ids) {
            let open = db.open_book(id).unwrap();
            assert_eq!((open.book.current_page, open.book.read_count), (n * 10, n));
            assert_eq!(open.notes[0].body, format!("nota {n}"));
        }
        db.set_widget_books(&ids[..2]).unwrap();
        db.set_widget_books(&ids[1..3]).unwrap(); // replaces the earlier choice
        let chosen: Vec<bool> = ids.iter().map(|&id| db.book(id).unwrap().in_widget).collect();
        assert_eq!(chosen, [false, true, true, false, false]);
    }

    #[test]
    fn backup_is_a_usable_copy() {
        let dir = Folder::new("backup");
        let db = Db::open(&dir.file("library.db")).unwrap();
        let copy = dir.file("library.backup.db");
        db.backup(&copy).unwrap();
        db.import("a.pdf", "h", 1).unwrap();
        db.backup(&copy).unwrap(); // replaces the earlier one
        assert_eq!(Db::open(&copy).unwrap().list().unwrap().len(), 1);
    }

    #[test]
    fn a_damaged_database_is_reported_not_overwritten() {
        let dir = Folder::new("damaged");
        let file = dir.file("library.db");
        fs::write(&file, vec![b'x'; 8192]).unwrap();
        assert!(Db::open(&file).is_err());
        assert_eq!(fs::read(&file).unwrap().len(), 8192);
    }

    #[test]
    fn only_pdfs_are_accepted() {
        let dir = Folder::new("fingerprint");
        let (pdf, txt) = (dir.file("a.pdf"), dir.file("b.pdf"));
        fs::write(&pdf, b"%PDF-1.4 hello").unwrap();
        fs::write(&txt, b"just text").unwrap();
        let (hash, size) = fingerprint(&pdf).unwrap();
        assert_eq!((hash.len(), size), (64, 14));
        assert!(fingerprint(&txt).is_err());
    }
}
