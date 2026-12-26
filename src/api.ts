// The typed boundary with the Rust side.
import { invoke } from "@tauri-apps/api/core";
import { toast } from "./ui.ts";

export type Kind = "academic" | "fiction";
export type Theme = "light" | "sepia" | "dark";

export interface Book {
  id: number;
  path: string;
  size: number;
  title: string;
  author: string;
  kind: Kind;
  theme: Theme;
  pageCount: number;
  currentPage: number;
  scroll: number;
  zoom: string;
  twoPage: boolean;
  lastOpenedAt: number | null;
  readCount: number;
  hasCover: boolean;
}

export interface OpenBook {
  book: Book;
  pagesRead: number[];
  bookmarks: number[];
  notes: { page: number; body: string }[];
}

export interface Position { page: number; scroll: number; zoom: string; twoPage: boolean; theme: Theme }

// Saves run one at a time and in order, so an older position can never
// overwrite a newer one.
let queue: Promise<unknown> = Promise.resolve();
function save(command: string, args: Record<string, unknown>): Promise<void> {
  const run = queue.then(() => invoke<void>(command, args));
  queue = run.catch((e) => toast(`Couldn't save: ${e}`, true));
  return run.catch(() => {});
}

/** Resolves once everything asked for so far has been written. */
export const saved = () => queue;

export const api = {
  list: () => invoke<Book[]>("list_books"),
  import: (path: string) => invoke<Book>("import_book", { path }),
  relocate: (id: number, path: string) => invoke<void>("relocate_book", { id, path }),
  acceptChanged: (id: number) => invoke<void>("accept_changed_file", { id }),
  checkFile: (id: number) => invoke<"ok" | "missing" | "changed">("check_file", { id }),
  open: (id: number) => invoke<OpenBook>("open_book", { id }),
  readRange: (id: number, begin: number, end: number) => invoke<ArrayBuffer>("read_range", { id, begin, end }),
  cover: (id: number) => invoke<ArrayBuffer>("get_cover", { id }),
  setCover: (id: number, image: Uint8Array) =>
    invoke<void>("set_cover", image, { headers: { "book-id": String(id) } }),
  setPageCount: (id: number, count: number) => invoke<void>("set_page_count", { id, count }),
  setDetails: (id: number, title: string, author: string) => invoke<void>("set_details", { id, title, author }),
  setKind: (id: number, kind: Kind) => invoke<void>("set_kind", { id, kind }),
  remove: (id: number) => invoke<void>("remove_book", { id }),
  savePosition: (id: number, position: Position) => save("save_position", { id, position }),
  markRead: (id: number, pages: number[], read: boolean) => save("mark_read", { id, pages, read }),
  setBookmark: (id: number, page: number, on: boolean) => save("set_bookmark", { id, page, on }),
  saveNote: (id: number, page: number, body: string) => save("save_note", { id, page, body }),
};
