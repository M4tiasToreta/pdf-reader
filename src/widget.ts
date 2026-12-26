import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type Book } from "./api.ts";
import { percentRead, widgetBooks } from "./text.ts";
import { h } from "./ui.ts";

const REFRESH_MS = 5000;
const root = document.getElementById("app")!;
const win = getCurrentWindow();
document.body.classList.add("widget");

let shown = "";
const covers = new Map<number, string>();

const start = (id: number | null) => api.openInReader(id).catch((e) => show([h("p", {}, String(e))]));

function show(content: HTMLElement[]) {
  root.replaceChildren(
    ...content,
    h("button", { className: "close", title: "Close the widget", "aria-label": "Close the widget", onClick: () => win.close() }, "×"));
  // Dragging works from anything that isn't a button.
  for (const el of [root, ...root.querySelectorAll<HTMLElement>("*:not(button, button *)")]) el.setAttribute("data-tauri-drag-region", "");
  void api.fitWidget(root.offsetHeight).catch(console.warn);
}

async function cover(book: Book): Promise<HTMLElement> {
  if (book.hasCover && !covers.has(book.id)) {
    covers.set(book.id, URL.createObjectURL(new Blob([await api.cover(book.id)], { type: "image/jpeg" })));
  }
  const src = covers.get(book.id);
  return h("div", { className: "cover" }, src ? h("img", { src, alt: "", draggable: false }) : null);
}

const place = (b: Book) => `Page ${b.currentPage} of ${b.pageCount} · ${percentRead(b.readCount, b.pageCount)}% read`;
const bar = (b: Book) => h("div", { className: "progress" }, h("i", { style: `width:${percentRead(b.readCount, b.pageCount)}%` }));

async function single(book: Book) {
  return [h("div", { className: "one" }, await cover(book),
    h("div", { className: "info" },
      h("strong", { title: book.title }, book.title), h("span", { className: "muted" }, place(book)), bar(book),
      h("button", { className: "primary", onClick: () => start(book.id) }, "Continue reading")))];
}

async function several(books: Book[]) {
  const rows = await Promise.all(books.map(async (book) =>
    h("button", { className: "book", title: `Continue ${book.title}`, onClick: () => start(book.id) }, await cover(book),
      h("span", { className: "info" }, h("strong", {}, book.title), h("span", { className: "muted" }, place(book)), bar(book)))));
  return [h("div", { className: "handle" }, "Continue reading"), ...rows];
}

const empty = () => [h("div", { className: "info" },
  h("strong", {}, "PDF Reader"), h("span", { className: "muted" }, "The books you're reading will show up here."),
  h("button", { className: "primary", onClick: () => start(null) }, "Open library"))];

async function refresh() {
  try {
    const books = widgetBooks(await api.list());
    // Redrawing only on change keeps the buttons from losing focus or a click.
    const state = JSON.stringify(books.map((b) => [b.id, b.title, b.currentPage, b.pageCount, b.readCount, b.hasCover]));
    if (state === shown) return;
    show(books.length > 1 ? await several(books) : books[0] ? await single(books[0]) : empty());
    shown = state;
  } catch (e) {
    shown = "";
    show([h("p", {}, String(e))]);
  }
}

let moved = 0;
void win.onMoved(() => {
  clearTimeout(moved);
  moved = window.setTimeout(() => void api.saveWidgetPosition().catch(console.warn), 400);
});
window.addEventListener("contextmenu", (e) => e.preventDefault());
setInterval(() => void refresh(), REFRESH_MS);
void refresh();
