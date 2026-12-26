<div align="center">
  <img src="app-icon.svg" width="88" alt="">
  <h1>PDF Reader</h1>
  <p>A Windows desktop reader for textbooks and novels that remembers which pages you've read and where you stopped.</p>
  <p>Built with Rust, Tauri 2, TypeScript, PDF.js and SQLite.</p>
</div>

![The library, with reading progress for each book](docs/library.png)

## Features

- **Picks up where you left off.** Every book reopens on the same page, scroll position and zoom.
- **Knows what you've actually read.** A page counts after 5 seconds on screen, so flipping past doesn't. The bar along the bottom shows which parts of the book you've covered.
- **Recognises books by content.** Rename or move a PDF, point the app to it or add it again, and your progress is still there.
- **Stays on your PC.** Reading data lives in one local SQLite file, and the app never modifies your PDFs.

### On your desktop

**Desktop widget**, in the library, puts a small card on your desktop with up to three books: the ones you're furthest along in, or the ones you pick. Click a book to continue it. The card keeps working while the reader is closed, stays visible with <kbd>Win</kbd>+<kbd>D</kbd>, remembers where you drag it, and can open with Windows.

### For academic books

Underlining, bookmarks, a note for each page, and a two-page view. The table of contents shows how much of each chapter you've read and where your bookmarks are. Page numbers follow the ones printed in the book when the PDF includes them, and after following a reference you can jump straight back.

![Reading a textbook with its table of contents](docs/academic.png)

Search ignores case, accents and line breaks, so `definicao` finds "definição".

![Search results highlighted on the page](docs/search.png)

### For fiction

Nothing on screen but the page. Move the pointer to the top edge for the toolbar.

![A novel in sepia with no toolbar](docs/fiction.png)

### Light, sepia and dark

![Two-page view in the dark theme](docs/dark.png)

## Build it

There is no ready-made download yet. You need Windows 10 or 11 with WebView2 (included in Windows 11), plus:

- [Node.js](https://nodejs.org) 24 or later
- [Rust](https://rustup.rs)
- Visual Studio or its Build Tools, with **Desktop development with C++**

```sh
git clone https://github.com/M4tiasToreta/pdf-reader.git
cd pdf-reader
npm install
npm run app:build
```

The app is then at `src-tauri/target/release/pdf-reader.exe`. The first build takes a few minutes.

## Keyboard shortcuts

| Key | Action |
|---|---|
| <kbd>←</kbd> <kbd>→</kbd> | Turn the page |
| <kbd>Space</kbd>, <kbd>Shift</kbd>+<kbd>Space</kbd> | Scroll, then turn the page |
| <kbd>Ctrl</kbd>+<kbd>F</kbd>, then <kbd>Enter</kbd> or <kbd>Shift</kbd>+<kbd>Enter</kbd> | Search, next or previous match |
| <kbd>Alt</kbd>+<kbd>←</kbd>, <kbd>Alt</kbd>+<kbd>→</kbd> | Back or forward after a jump |
| Right mouse button | Click a word or drag across several to underline; do it again to erase |
| <kbd>B</kbd> | Bookmark the page |
| <kbd>M</kbd> | Mark as read or unread |
| <kbd>Ctrl</kbd>+<kbd>+</kbd> / <kbd>-</kbd> / <kbd>0</kbd> | Zoom in, zoom out, fit page |
| <kbd>F9</kbd>, <kbd>F11</kbd> | Side panel, full screen |

## Where your data is

`%LOCALAPPDATA%\PdfReader\library.db`. A copy, `library.backup.db`, is refreshed each time the app starts. To restore it, close the app and copy the backup over `library.db`.

## Development

```sh
npm run app       # run the app, reloading on changes
npm test          # search and page-number tests
npm run build     # type-check and build the interface
cd src-tauri && cargo test   # database tests; run the build above once first
```

| Path | Contents |
|---|---|
| `src/` | The interface: library, reader, search |
| `src-tauri/src/db.rs` | Everything that is saved |
| `src-tauri/src/lib.rs` | The commands the interface can call |

`npm run app` uses your real library. Set `PDF_READER_DATA_DIR` to another folder to work on a separate one.

## Limitations

- Scanned books display, but can't be searched, since they contain no text.
- Windows is the only platform it has been tested on.
