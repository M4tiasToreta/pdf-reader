import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { TextLayer, type PDFDocumentProxy, type RenderTask } from "pdfjs-dist";
import { api, type Book, type OpenBook, type Theme } from "./api.ts";
import { loadPdf } from "./pdf.ts";
import {
  findMatches, fold, joinWords, locateWord, pageText, parsePage, sectionEnds, spread, wordsIn,
  type Folded, type Match, type PageText, type TextItem, type Word,
} from "./text.ts";
import { h, toast } from "./ui.ts";

/** How long a page must stay in view, with the window focused, to count as read. */
const READ_AFTER_MS = 5000;
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const MAX_CANVAS_PIXELS = 32_000_000;

interface Rendered { canvas: HTMLCanvasElement; task: RenderTask | null; done: Promise<void> }
interface IndexedPage extends PageText { folded: Folded; words: Word[] }
interface Hit { page: number; match: Match; index: number }
/** A right-button drag in progress: from the word it began on to the one under the pointer. */
interface Stroke {
  page: number;
  el: HTMLElement;
  boxes: { word: number; x1: number; y1: number; x2: number; y2: number }[];
  from: number;
  to: number;
  erase: boolean;
}
interface Place { page: number; scroll: number }
type Panel = "contents" | "search" | "notes";

export class Reader {
  readonly el: HTMLElement;
  #book: Book;
  #doc: PDFDocumentProxy;
  #closePdf: () => void;
  #labels: string[] | null = null;

  #page: number;
  #zoom: string;
  #theme: Theme;
  #twoPage: boolean;
  #scale = 1;
  #read: Set<number>;
  #bookmarks: Set<number>;
  #notes: Map<number, string>;
  #back: Place[] = [];
  #forward: Place[] = [];

  #cache = new Map<string, Rendered>();
  #texts = new Map<number, Promise<IndexedPage>>();
  #drawing = 0;
  #layers = new Map<number, HTMLElement[]>();
  /** Text of the pages on screen, once their text layer is ready. */
  #shown = new Map<number, IndexedPage>();
  #underlines = new Map<number, Word[]>();
  #stroke: Stroke | null = null;

  #dwell = 0;
  #autoMark = true;
  #hits: Hit[] = [];
  #current: Hit | null = null;
  #searching = 0;
  #fullscreen = false;
  #closed = false;
  #scrollTimer = 0;
  #noteTimer = 0;
  #pendingNotes = new Map<number, string>();
  #lastFlip = 0;
  #outline: { page: number; depth: number; end: number; el: HTMLElement; marks: HTMLElement }[] = [];
  #chapter: HTMLElement | null = null;
  #stop = new AbortController();
  #ticker: number;
  #resize: ResizeObserver;

  #stage = h("div", { className: "stage", tabIndex: 0 });
  #sheet = h("div", { className: "sheet" });
  #input = h("input", { className: "page-input", "aria-label": "Page", spellcheck: false });
  #total = h("span", { className: "muted" });
  #readButton = h("button", { onClick: () => this.#toggleRead() });
  #zoomSelect = h("select", { "aria-label": "Zoom", onChange: () => this.#setZoom(this.#zoomSelect.value) });
  #themeSelect = h("select", { "aria-label": "Page colour", onChange: () => this.#setTheme(this.#themeSelect.value as Theme) },
    h("option", { value: "light" }, "Light"), h("option", { value: "sepia" }, "Sepia"), h("option", { value: "dark" }, "Dark"));
  #spreadButton = h("button", { onClick: () => this.#toggleSpread() }, "Two pages");
  #backButton = h("button", { title: "Back to where you jumped from (Alt+Left)", onClick: () => this.#travel(this.#back, this.#forward) }, "Return");
  #strip = h("div", { className: "strip", title: "Pages you've read. Click to jump." });
  #marker = h("i", {});
  #panels = {
    contents: h("div", { className: "panel" }),
    search: h("div", { className: "panel" }),
    notes: h("div", { className: "panel" }),
  };
  #tabs: Record<string, HTMLButtonElement> = {};
  #searchInput = h("input", { type: "search", placeholder: "Search this book", "aria-label": "Search this book" });
  #searchInfo = h("p", { className: "muted" });
  #results = h("div", {});

  static async open(data: OpenBook, onExit: () => void): Promise<Reader> {
    const { doc, close } = await loadPdf(data.book, true, (e) => toast(String(e), true));
    try {
      if (data.book.pageCount !== doc.numPages) await api.setPageCount(data.book.id, doc.numPages);
      const labels = await doc.getPageLabels().catch(() => null);
      return new Reader(data, doc, close, labels, onExit);
    } catch (e) {
      close();
      throw e;
    }
  }

  private constructor(data: OpenBook, doc: PDFDocumentProxy, close: () => void, labels: string[] | null, onExit: () => void) {
    const book = (this.#book = data.book);
    this.#doc = doc;
    this.#closePdf = close;
    // Labels that only repeat 1, 2, 3… add nothing.
    this.#labels = labels?.some((l, i) => l !== String(i + 1)) ? labels : null;
    this.#zoom = book.zoom;
    this.#theme = book.theme;
    this.#twoPage = book.twoPage;
    this.#page = spread(book.currentPage, book.twoPage, doc.numPages)[0];
    this.#read = new Set(data.pagesRead);
    this.#bookmarks = new Set(data.bookmarks);
    this.#notes = new Map(data.notes.map((n) => [n.page, n.body]));
    for (const { page, start, end, word } of data.underlines) {
      this.#underlines.set(page, [...(this.#underlines.get(page) ?? []), { start, end, word }]);
    }

    const tab = (id: Panel, name: string) =>
      (this.#tabs[id] = h("button", { role: "tab", onClick: () => this.#showPanel(id) }, name));
    this.el = h("div", { className: `reader ${book.kind}` },
      h("div", { className: "toolbar" },
        h("button", { onClick: onExit }, "Library"),
        h("button", { title: "Show or hide the side panel (F9)", onClick: () => this.#toggleSidebar() }, "Panel"),
        this.#backButton,
        h("span", { className: "title", title: book.title }, book.title),
        h("button", { "aria-label": "Previous page", onClick: () => this.#flip(-1) }, "‹"),
        this.#input, this.#total,
        h("button", { "aria-label": "Next page", onClick: () => this.#flip(1) }, "›"),
        this.#readButton,
        this.#zoomSelect, this.#spreadButton, this.#themeSelect,
        h("button", { title: "Full screen (F11)", onClick: () => this.#setFullscreen(!this.#fullscreen) }, "Full screen")),
      h("div", { className: "body" },
        h("aside", {},
          h("div", { className: "tabs", role: "tablist" }, tab("contents", "Contents"), tab("search", "Search"), tab("notes", "Notes")),
          this.#panels.contents, this.#panels.search, this.#panels.notes),
        this.#stage),
      this.#strip);
    this.#stage.append(this.#sheet);
    this.el.classList.toggle("sidebar", book.kind === "academic");
    this.#panels.search.append(this.#searchInput, this.#searchInfo, this.#results);
    this.#showPanel("contents");
    this.#listen();
    this.#ticker = window.setInterval(() => this.#tick(), 500);

    let first = true;
    let timer = 0;
    this.#resize = new ResizeObserver(() => {
      if (first) { first = false; return; }
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (this.#zoom.startsWith("fit")) void this.#draw(this.#scroll());
      }, 120);
    });
  }

  /** Call once the element is in the page, since layout depends on its size. */
  async start() {
    this.#applyTheme();
    this.#stage.focus();
    this.#resize.observe(this.#stage);
    void this.#loadOutline();
    await this.#draw(this.#book.scroll);
  }

  async close() {
    if (this.#closed) return;
    this.#savePosition();
    this.flush();
    this.#closed = true;
    this.#stop.abort();
    this.#resize.disconnect();
    clearInterval(this.#ticker);
    clearTimeout(this.#scrollTimer);
    this.#searching++;
    CSS.highlights.clear();
    if (this.#fullscreen) await this.#setFullscreen(false);
    this.#closePdf();
  }

  /** Hands anything still waiting on a timer to the save queue. */
  flush() {
    clearTimeout(this.#noteTimer);
    for (const [page, body] of this.#pendingNotes) void api.saveNote(this.#book.id, page, body);
    this.#pendingNotes.clear();
    if (!this.#closed) this.#savePosition();
  }

  // --- Moving around ---

  get #visible() { return spread(this.#page, this.#twoPage, this.#doc.numPages); }
  #label(page: number) { return this.#labels?.[page - 1] || String(page); }
  #scroll() { return this.#stage.scrollTop / Math.max(1, this.#stage.scrollHeight); }

  #savePosition() {
    void api.savePosition(this.#book.id, {
      page: this.#page, scroll: this.#scroll(), zoom: this.#zoom, twoPage: this.#twoPage, theme: this.#theme,
    });
  }

  #flip(direction: 1 | -1, toBottom = false) {
    const pages = this.#visible;
    const target = direction > 0 ? pages.at(-1)! + 1 : pages[0] - 1;
    if (target < 1 || target > this.#doc.numPages) return;
    void this.#goTo(target, { scroll: toBottom ? 1 : 0 });
  }

  /** `jump` remembers the current place, so a reference can be followed and returned from. */
  async #goTo(page: number, { scroll = 0, jump = false, top }: { scroll?: number; jump?: boolean; top?: number } = {}) {
    if (jump) {
      this.#back.push({ page: this.#page, scroll: this.#scroll() });
      this.#forward = [];
    }
    const next = spread(page, this.#twoPage, this.#doc.numPages)[0];
    if (next !== this.#page) {
      this.#page = next;
      this.#dwell = 0;
      this.#autoMark = true;
    }
    await this.#draw(scroll, top === undefined ? undefined : { page, top });
  }

  #travel(from: Place[], to: Place[]) {
    const place = from.pop();
    if (!place) return;
    to.push({ page: this.#page, scroll: this.#scroll() });
    void this.#goTo(place.page, { scroll: place.scroll });
  }

  async #follow(dest: unknown) {
    const target = await this.#resolve(dest);
    if (target) await this.#goTo(target.page, { jump: true, top: target.top });
    else toast("That link doesn't lead anywhere in this PDF.");
  }

  async #resolve(dest: unknown): Promise<{ page: number; top?: number } | null> {
    try {
      const d = typeof dest === "string" ? await this.#doc.getDestination(dest) : (dest as any[] | null);
      if (!Array.isArray(d) || d[0] == null) return null;
      const page = typeof d[0] === "number" ? d[0] + 1 : (await this.#doc.getPageIndex(d[0])) + 1;
      if (page < 1 || page > this.#doc.numPages) return null;
      const y = d[1]?.name === "XYZ" ? d[3] : /^FitB?H$/.test(d[1]?.name) ? d[2] : null;
      return { page, top: typeof y === "number" ? y : undefined };
    } catch {
      return null;
    }
  }

  // --- Drawing ---

  /** Shows the current page(s), then restores the scroll position or lines up `target`. */
  async #draw(scroll: number, target?: { page: number; top: number }) {
    const drawing = ++this.#drawing;
    const numbers = this.#visible;
    this.#updateChrome();
    try {
      const pages = await Promise.all(numbers.map((n) => this.#doc.getPage(n)));
      if (drawing !== this.#drawing) return;
      const sizes = pages.map((p) => p.getViewport({ scale: 1 }));
      const width = sizes.reduce((sum, v) => sum + v.width, 0);
      const height = Math.max(...sizes.map((v) => v.height));
      const roomX = this.#stage.offsetWidth - 48;
      const roomY = this.#stage.offsetHeight - 32;
      const scale = (this.#scale = Math.max(0.1,
        this.#zoom === "fit-page" ? Math.min(roomX / width, roomY / height)
        : this.#zoom === "fit-width" ? roomX / width
        : (Number(this.#zoom) || 1) * (96 / 72)));

      const key = (n: number) => `${n}@${scale}@${devicePixelRatio}`;
      const wanted = new Set(numbers.map(key));
      // Stop unfinished work for pages already flipped past.
      for (const [k, r] of this.#cache) if (!wanted.has(k) && r.task) { r.task.cancel(); this.#cache.delete(k); }

      const layers = new Map<number, HTMLElement[]>();
      const sheets = await Promise.all(pages.map(async (page, i) => {
        const n = numbers[i];
        const viewport = page.getViewport({ scale });
        const canvas = this.#render(n, page, viewport, key(n));
        const textEl = h("div", { className: "textLayer" });
        const el = h("div", {
          className: "page", "data-page": n,
          style: `width:${viewport.width}px;height:${viewport.height}px;--total-scale-factor:${scale};--scale-round-x:1px;--scale-round-y:1px`,
        }, canvas.canvas, textEl, this.#ribbon(n));
        const extras = async () => {
          const content = await page.getTextContent();
          const layer = new TextLayer({ textContentSource: content, container: textEl, viewport });
          await layer.render();
          layers.set(n, layer.textDivs);
          for (const a of await page.getAnnotations()) {
            if (a.subtype !== "Link" || !(a.dest || a.url)) continue;
            const [x1, y1] = viewport.convertToViewportPoint(a.rect[0], a.rect[1]);
            const [x2, y2] = viewport.convertToViewportPoint(a.rect[2], a.rect[3]);
            el.append(h("a", {
              className: "link", href: "#", title: a.url ?? "",
              style: `left:${Math.min(x1, x2)}px;top:${Math.min(y1, y2)}px;width:${Math.abs(x2 - x1)}px;height:${Math.abs(y2 - y1)}px`,
              onClick: (e: Event) => {
                e.preventDefault();
                if (a.dest) void this.#follow(a.dest);
                else openUrl(a.url).catch((err) => toast(`Couldn't open the link: ${err}`, true));
              },
            }));
          }
        };
        await canvas.done;
        // Selectable text is a bonus: never hold back or lose the page over it.
        return { el, viewport, extras: () => extras().catch((e) => console.warn("text layer", e)) };
      }));
      if (drawing !== this.#drawing) return;

      this.#stroke = null;
      this.#layers = new Map();
      this.#shown = new Map();
      this.#sheet.replaceChildren(...sheets.map((s) => s.el));
      const at = target && sheets[numbers.indexOf(target.page)];
      if (at) {
        const [, y] = at.viewport.convertToViewportPoint(0, target.top);
        this.#stage.scrollTop = at.el.offsetTop + y - 24;
      } else {
        this.#stage.scrollTop = scroll * this.#stage.scrollHeight;
      }
      this.#savePosition();

      const [texts] = await Promise.all([
        Promise.all(numbers.map((n) => this.#text(n).catch(() => null))),
        ...sheets.map((s) => s.extras()),
      ]);
      if (drawing !== this.#drawing) return;
      this.#layers = layers;
      numbers.forEach((n, i) => { const text = texts[i]; if (text) this.#shown.set(n, text); });
      this.#highlight();
      this.#paintUnderlines();
      void this.#prepareNext(key);
    } catch (e: any) {
      if (drawing !== this.#drawing || this.#closed || e?.name === "RenderingCancelledException") return;
      this.#sheet.replaceChildren(h("p", { className: "empty" }, `This page couldn't be shown: ${e?.message ?? e}`));
    }
  }

  #render(n: number, page: Awaited<ReturnType<PDFDocumentProxy["getPage"]>>, viewport: ReturnType<typeof page.getViewport>, key: string): Rendered {
    const known = this.#cache.get(key);
    if (known) {
      // Re-insert so the least recently used page is dropped first.
      this.#cache.delete(key);
      this.#cache.set(key, known);
      return known;
    }
    const area = viewport.width * viewport.height;
    const density = Math.min(devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / area));
    const canvas = h("canvas", { width: Math.floor(viewport.width * density), height: Math.floor(viewport.height * density), "aria-label": `Page ${n}` });
    const task = page.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
    const entry: Rendered = { canvas, task, done: task.promise.then(() => { entry.task = null; }) };
    entry.done.catch(() => this.#cache.delete(key));
    this.#cache.set(key, entry);
    for (const [old, r] of this.#cache) {
      if (this.#cache.size <= 6) break;
      if (old !== key && !r.task && !r.canvas.isConnected) this.#cache.delete(old);
    }
    return entry;
  }

  /** Draws the following page ahead of time so turning to it is instant. */
  async #prepareNext(key: (n: number) => string) {
    const next = this.#visible.at(-1)! + 1;
    if (next > this.#doc.numPages || this.#zoom.startsWith("fit") === false && this.#scale > 3) return;
    const drawing = this.#drawing;
    try {
      const pages = spread(next, this.#twoPage, this.#doc.numPages);
      const proxies = await Promise.all(pages.map((n) => this.#doc.getPage(n)));
      if (drawing !== this.#drawing || this.#closed) return;
      pages.forEach((n, i) => this.#render(n, proxies[i], proxies[i].getViewport({ scale: this.#scale }), key(n)).done.catch(() => {}));
    } catch { /* It will be drawn, or the error shown, when reached. */ }
  }

  #ribbon(n: number) {
    const on = this.#bookmarks.has(n);
    return h("button", {
      className: on ? "ribbon on" : "ribbon", title: on ? "Remove bookmark (B)" : "Bookmark this page (B)",
      "aria-label": `Bookmark page ${this.#label(n)}`, "aria-pressed": String(on), onClick: () => this.#toggleBookmark(n),
    });
  }

  #updateChrome() {
    const pages = this.#visible;
    const count = this.#doc.numPages;
    if (document.activeElement !== this.#input) this.#input.value = this.#label(pages[0]);
    this.#total.textContent = this.#labels ? `(${pages[0]} of ${count})` : `of ${count}`;
    const read = pages.every((p) => this.#read.has(p));
    this.#readButton.textContent = read ? "✓ Read" : "Mark read";
    this.#readButton.title = read ? "Mark as not read (M)" : "Pages are marked automatically after 5 seconds (M)";
    this.#readButton.classList.toggle("on", read);
    this.#backButton.hidden = !this.#back.length;
    this.#spreadButton.classList.toggle("on", this.#twoPage);
    this.#spreadButton.setAttribute("aria-pressed", String(this.#twoPage));

    const options: [string, string][] = [["fit-page", "Fit page"], ["fit-width", "Fit width"],
      ...ZOOMS.map((z): [string, string] => [String(z), `${z * 100}%`])];
    if (!options.some(([v]) => v === this.#zoom)) options.push([this.#zoom, `${Math.round(Number(this.#zoom) * 100)}%`]);
    this.#zoomSelect.replaceChildren(...options.map(([value, name]) => h("option", { value }, name)));
    this.#zoomSelect.value = this.#zoom;

    this.#drawStrip();
    this.#drawNotes();
    this.#markChapter();
    this.#drawMarks();
  }

  /** The bar along the bottom: which parts of the book have been read. */
  #drawStrip() {
    const count = this.#doc.numPages;
    const at = (p: number) => `${((p - 1) / count) * 100}%`;
    const runs: HTMLElement[] = [];
    const sorted = [...this.#read].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length; ) {
      let j = i;
      while (sorted[j + 1] === sorted[j] + 1) j++;
      runs.push(h("b", { style: `left:${at(sorted[i])};width:${((sorted[j] - sorted[i] + 1) / count) * 100}%` }));
      i = j + 1;
    }
    this.#marker.style.left = at(this.#page);
    this.#strip.replaceChildren(...runs, this.#marker);
    this.#strip.setAttribute("aria-label", `${this.#read.size} of ${count} pages read`);
  }

  // --- Reading progress, bookmarks, notes ---

  #tick() {
    if (!this.#autoMark || !document.hasFocus() || document.hidden) return;
    const pages = this.#visible.filter((p) => !this.#read.has(p));
    if (!pages.length) return;
    this.#dwell += 500;
    if (this.#dwell >= READ_AFTER_MS) this.#mark(pages, true);
  }

  #mark(pages: number[], read: boolean) {
    for (const p of pages) if (read) this.#read.add(p); else this.#read.delete(p);
    void api.markRead(this.#book.id, pages, read);
    this.#updateChrome();
  }

  #toggleRead() {
    const pages = this.#visible;
    const read = pages.every((p) => this.#read.has(p));
    // After unmarking by hand, don't mark it straight back.
    this.#autoMark = false;
    this.#mark(pages, !read);
  }

  #toggleBookmark(page = this.#visible[0]) {
    const on = !this.#bookmarks.has(page);
    if (on) this.#bookmarks.add(page); else this.#bookmarks.delete(page);
    void api.setBookmark(this.#book.id, page, on);
    this.#sheet.querySelector(`[data-page="${page}"] .ribbon`)?.replaceWith(this.#ribbon(page));
    this.#drawNotes();
    this.#drawMarks();
  }

  #editNote(page: number, body: string) {
    if (body.trim()) this.#notes.set(page, body); else this.#notes.delete(page);
    this.#pendingNotes.set(page, body);
    clearTimeout(this.#noteTimer);
    this.#noteTimer = window.setTimeout(() => { this.flush(); this.#drawNoteList(); }, 500);
  }

  #noteList = h("div", {});
  #notePages = "";
  #drawNotes() {
    const pages = this.#visible;
    // Rebuilding the editors would interrupt typing, so only do it when the page changes.
    if (this.#notePages !== pages.join()) {
      this.#notePages = pages.join();
      this.#panels.notes.replaceChildren(
        ...pages.map((p) => h("label", {}, `Note for page ${this.#label(p)}`,
          h("textarea", { rows: 6, value: this.#notes.get(p) ?? "", onInput: (e: Event) => this.#editNote(p, (e.target as HTMLTextAreaElement).value) }))),
        this.#noteList);
    }
    this.#drawNoteList();
  }

  #drawNoteList() {
    const pages = [...new Set([...this.#bookmarks, ...this.#notes.keys()])].sort((a, b) => a - b);
    this.#noteList.replaceChildren(
      h("h3", {}, "Bookmarks and notes"),
      ...(pages.length ? pages.map((p) => h("button", { className: "entry", onClick: () => this.#goTo(p, { jump: true }) },
        h("strong", {}, `${this.#bookmarks.has(p) ? "Bookmark, page" : "Page"} ${this.#label(p)}`),
        this.#notes.has(p) && h("span", {}, this.#notes.get(p)!)))
        : [h("p", { className: "muted" }, "Press B to bookmark a page, or write a note above. To underline, drag across words with the right mouse button; do it again to erase.")]));
  }

  // --- Contents ---

  async #loadOutline() {
    const panel = this.#panels.contents;
    const outline = await this.#doc.getOutline().catch(() => null);
    if (!outline?.length) {
      panel.replaceChildren(h("p", { className: "muted" }, "This PDF has no table of contents."));
      return;
    }
    const pending: { dest: unknown; depth: number; el: HTMLElement; marks: HTMLElement; number: HTMLElement }[] = [];
    const add = (items: typeof outline, depth: number) => {
      for (const item of items) {
        const number = h("span", { className: "muted" });
        const marks = h("span", { className: "marks" });
        const el = h("button", { className: "entry chapter", style: `padding-left:${12 + depth * 14}px`, onClick: () => item.dest && this.#follow(item.dest) },
          h("span", {}, item.title), marks, number);
        panel.append(el);
        pending.push({ dest: item.dest, depth, el, marks, number });
        add(item.items, depth + 1);
      }
    };
    add(outline, 0);
    const found: { page: number; depth: number; el: HTMLElement; marks: HTMLElement }[] = [];
    for (const { dest, depth, el, marks, number } of pending) {
      if (this.#closed) return;
      const target = dest ? await this.#resolve(dest) : null;
      if (!target) continue;
      number.textContent = this.#label(target.page);
      found.push({ page: target.page, depth, el, marks });
    }
    const ends = sectionEnds(found, this.#doc.numPages);
    this.#outline = found.map((entry, i) => ({ ...entry, end: ends[i] }));
    this.#markChapter();
    this.#drawMarks();
  }

  #markChapter() {
    const last = this.#visible.at(-1)!;
    let current: HTMLElement | null = null;
    let best = 0;
    for (const { page, el } of this.#outline) {
      el.classList.remove("on");
      if (page <= last && page >= best) { best = page; current = el; }
    }
    current?.classList.add("on");
    // Only follow along when the chapter changes, not each time a page is marked.
    if (current !== this.#chapter) current?.scrollIntoView({ block: "nearest" });
    this.#chapter = current;
  }

  /** Shows on each contents entry how much of it is read and whether it holds a bookmark. */
  #drawMarks() {
    const within = (pages: Set<number>, from: number, to: number) => {
      let n = 0;
      for (const p of pages) if (p >= from && p <= to) n++;
      return n;
    };
    for (const { page, end, marks } of this.#outline) {
      const total = end - page + 1;
      const read = within(this.#read, page, end);
      const bookmarks = within(this.#bookmarks, page, end);
      marks.replaceChildren(
        ...(bookmarks ? [h("i", { className: "flag", role: "img", title: `${bookmarks} bookmarked`, "aria-label": `${bookmarks} bookmarked` })] : []),
        ...(read ? [h("span", { className: read === total ? "done" : "muted", title: `${read} of ${total} pages read` }, read === total ? "✓" : `${read}/${total}`)] : []));
    }
  }

  // --- Search ---

  #text(page: number): Promise<IndexedPage> {
    let text = this.#texts.get(page);
    if (!text) {
      text = this.#doc.getPage(page).then((p) => p.getTextContent()).then((content) => {
        const indexed = pageText(content.items.filter((i) => "str" in i) as TextItem[]);
        return { ...indexed, folded: fold(indexed.text), words: wordsIn(indexed.text) };
      });
      text.catch(() => this.#texts.delete(page));
      this.#texts.set(page, text);
    }
    return text;
  }

  async #search(query: string) {
    const run = ++this.#searching;
    this.#hits = [];
    this.#current = null;
    this.#results.replaceChildren();
    this.#highlight();
    if (!query.trim()) { this.#searchInfo.textContent = ""; return; }
    const count = this.#doc.numPages;
    const limit = 500;
    let anyText = false;
    for (let page = 1; page <= count && this.#hits.length < limit; page++) {
      const text = await this.#text(page).catch(() => null);
      if (run !== this.#searching) return;
      if (text?.text.trim()) anyText = true;
      const matches = text ? findMatches(text.folded, query) : [];
      for (const match of matches) {
        const hit: Hit = { page, match, index: this.#hits.length };
        this.#hits.push(hit);
        const clip = (a: number, b: number) => text!.text.slice(Math.max(0, a), b).replace(/\n/g, " ");
        this.#results.append(h("button", { className: "entry", onClick: () => this.#showHit(hit, true) },
          h("strong", {}, `Page ${this.#label(page)}`),
          h("span", {}, clip(match.start - 40, match.start), h("mark", {}, clip(match.start, match.end)), clip(match.end, match.end + 60))));
      }
      if (matches.length && this.#visible.includes(page)) this.#highlight();
      if (page % 10 === 0) this.#searchInfo.textContent = `Searching… page ${page} of ${count}`;
    }
    const n = this.#hits.length;
    this.#searchInfo.textContent = n >= limit ? `Showing the first ${n} matches`
      : n ? `${n} ${n === 1 ? "match" : "matches"}`
      : anyText ? "No matches"
      : "This PDF has no searchable text. It is probably a scan.";
  }

  async #showHit(hit: Hit, jump: boolean) {
    this.#current = hit;
    if (this.#visible.includes(hit.page)) this.#highlight();
    else await this.#goTo(hit.page, { jump });
    this.#results.querySelector(".on")?.classList.remove("on");
    const entry = this.#results.children[hit.index];
    entry?.classList.add("on");
    entry?.scrollIntoView({ block: "nearest" });
  }

  #highlight() {
    CSS.highlights.delete("find");
    CSS.highlights.delete("find-current");
    void this.#paintHits();
  }

  async #paintHits() {
    const layers = this.#layers;
    const all: Range[] = [];
    const now: Range[] = [];
    for (const page of layers.keys()) {
      const hits = this.#hits.filter((x) => x.page === page);
      if (!hits.length) continue;
      const { starts } = await this.#text(page);
      if (layers !== this.#layers) return;
      for (const hit of hits) {
        (hit === this.#current ? now : all).push(...this.#ranges(page, starts, hit.match));
      }
    }
    if (layers !== this.#layers || this.#closed) return;
    CSS.highlights.set("find", new Highlight(...all));
    CSS.highlights.set("find-current", new Highlight(...now));
    if (now[0]) {
      const spot = now[0].getBoundingClientRect();
      const stage = this.#stage.getBoundingClientRect();
      if (spot.top < stage.top || spot.bottom > stage.bottom) this.#stage.scrollTop += spot.top - stage.top - stage.height / 3;
    }
  }

  /** The pieces of the text layer that cover part of a page's text. */
  #ranges(page: number, starts: number[], part: Match): Range[] {
    const divs = this.#layers.get(page) ?? [];
    const ranges: Range[] = [];
    for (let i = 0; i < starts.length && starts[i] < part.end; i++) {
      const node = divs[i]?.firstChild;
      const length = node?.textContent?.length ?? 0;
      const from = Math.max(0, part.start - starts[i]);
      const to = Math.min(length, part.end - starts[i]);
      if (!node || from >= to) continue;
      const range = new Range();
      range.setStart(node, from);
      range.setEnd(node, to);
      ranges.push(range);
    }
    return ranges;
  }

  // --- Underlining, with the right mouse button ---

  /** Draws the saved underlines, and the drag in progress as it would end up. */
  #paintUnderlines() {
    const ranges: Range[] = [];
    for (const [page, { text, starts, words }] of this.#shown) {
      const on = new Set<Word>();
      for (const saved of this.#underlines.get(page) ?? []) {
        const word = locateWord(saved, words);
        if (word) on.add(word);
      }
      if (this.#stroke?.page === page) {
        for (const word of this.#strokeWords(words)) if (this.#stroke.erase) on.delete(word); else on.add(word);
      }
      for (const run of joinWords(words.filter((w) => on.has(w)), text)) ranges.push(...this.#ranges(page, starts, run));
    }
    CSS.highlights.set("underline", new Highlight(...ranges));
  }

  #strokeWords(words: Word[]) {
    const { from, to } = this.#stroke!;
    return words.slice(Math.min(from, to), Math.max(from, to) + 1);
  }

  /** The word nearest the pointer. Being on the right line matters more than being close along it. */
  #nearest({ el, boxes }: Pick<Stroke, "el" | "boxes">, e: PointerEvent) {
    const origin = el.getBoundingClientRect();
    const x = e.clientX - origin.left;
    const y = e.clientY - origin.top;
    let best = { word: -1, distance: Infinity };
    for (const b of boxes) {
      const distance = Math.max(b.x1 - x, 0, x - b.x2) + 4 * Math.max(b.y1 - y, 0, y - b.y2);
      if (distance < best.distance) best = { word: b.word, distance };
    }
    return best;
  }

  #startStroke(e: PointerEvent) {
    const el = (e.target as HTMLElement).closest<HTMLElement>(".page");
    const page = Number(el?.dataset.page);
    const shown = this.#shown.get(page);
    if (!el || !shown) return;
    if (!shown.words.length) { toast("This page has no text to underline. It is probably a scan."); return; }
    const origin = el.getBoundingClientRect();
    const boxes = shown.words.flatMap((w, word) => this.#ranges(page, shown.starts, w).map((r) => {
      const b = r.getBoundingClientRect();
      return { word, x1: b.left - origin.left, y1: b.top - origin.top, x2: b.right - origin.left, y2: b.bottom - origin.top };
    }));
    const { word, distance } = this.#nearest({ el, boxes }, e);
    if (distance > 12) return;
    // Starting on an underlined word erases; starting anywhere else underlines.
    const erase = (this.#underlines.get(page) ?? []).some((u) => locateWord(u, shown.words) === shown.words[word]);
    this.#stroke = { page, el, boxes, from: word, to: word, erase };
    this.#stage.setPointerCapture(e.pointerId);
    this.#paintUnderlines();
  }

  #endStroke() {
    const stroke = this.#stroke;
    const shown = stroke && this.#shown.get(stroke.page);
    if (!shown) return;
    const chosen = new Set(this.#strokeWords(shown.words));
    const saved = this.#underlines.get(stroke.page) ?? [];
    const touched = saved.filter((u) => { const w = locateWord(u, shown.words); return w && chosen.has(w); });
    if (stroke.erase) {
      this.#underlines.set(stroke.page, saved.filter((u) => !touched.includes(u)));
      void api.setUnderlines(this.#book.id, stroke.page, touched, false);
    } else {
      for (const u of touched) chosen.delete(locateWord(u, shown.words)!);
      this.#underlines.set(stroke.page, [...saved, ...chosen]);
      void api.setUnderlines(this.#book.id, stroke.page, [...chosen], true);
    }
    this.#stroke = null;
    this.#paintUnderlines();
  }

  #cancelStroke() {
    if (!this.#stroke) return;
    this.#stroke = null;
    this.#paintUnderlines();
  }

  // --- View settings ---

  #setZoom(zoom: string) {
    this.#zoom = zoom;
    void this.#draw(this.#scroll());
  }

  #stepZoom(direction: 1 | -1) {
    const now = this.#scale / (96 / 72);
    const next = direction > 0 ? ZOOMS.find((z) => z > now * 1.01) : ZOOMS.findLast((z) => z < now * 0.99);
    if (next) this.#setZoom(String(next));
  }

  #setTheme(theme: Theme) {
    this.#theme = theme;
    this.#applyTheme();
    this.#savePosition();
  }

  #applyTheme() {
    this.el.dataset.theme = this.#theme;
    this.#themeSelect.value = this.#theme;
  }

  #toggleSpread() {
    this.#twoPage = !this.#twoPage;
    this.#page = this.#visible[0];
    void this.#draw(this.#scroll());
  }

  async #setFullscreen(on: boolean) {
    this.#fullscreen = on;
    this.el.classList.toggle("fullscreen", on);
    await getCurrentWindow().setFullscreen(on).catch((e) => toast(String(e), true));
  }

  #toggleSidebar(open?: boolean) { this.el.classList.toggle("sidebar", open); }

  #showPanel(id: Panel) {
    for (const [name, panel] of Object.entries(this.#panels)) {
      panel.hidden = name !== id;
      this.#tabs[name].setAttribute("aria-selected", String(name === id));
    }
    if (id === "search") this.#searchInput.focus();
  }

  // --- Input ---

  #listen() {
    const signal = this.#stop.signal;
    window.addEventListener("keydown", (e) => this.#key(e), { signal });

    this.#stage.addEventListener("scroll", () => {
      clearTimeout(this.#scrollTimer);
      this.#scrollTimer = window.setTimeout(() => this.#savePosition(), 300);
    }, { signal });

    this.#stage.addEventListener("pointerdown", (e) => { if (e.button === 2) this.#startStroke(e); }, { signal });
    this.#stage.addEventListener("pointermove", (e) => {
      if (!this.#stroke) return;
      const { word } = this.#nearest(this.#stroke, e);
      if (word !== this.#stroke.to) { this.#stroke.to = word; this.#paintUnderlines(); }
    }, { signal });
    // With another button also held, letting go of the right one arrives as a move.
    for (const type of ["pointerup", "pointermove"] as const) {
      this.#stage.addEventListener(type, (e) => { if (this.#stroke && !(e.buttons & 2)) this.#endStroke(); }, { signal });
    }
    this.#stage.addEventListener("pointercancel", () => this.#cancelStroke(), { signal });
    this.el.addEventListener("contextmenu", (e) => {
      if (!(e.target as HTMLElement).matches("input, textarea")) e.preventDefault();
    }, { signal });

    // Scrolling past the edge of a page turns it, once per gesture.
    this.#stage.addEventListener("wheel", (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        if (e.timeStamp - this.#lastFlip > 120) { this.#lastFlip = e.timeStamp; this.#stepZoom(e.deltaY < 0 ? 1 : -1); }
        return;
      }
      const s = this.#stage;
      const atEdge = e.deltaY > 0 ? s.scrollTop + s.clientHeight >= s.scrollHeight - 2 : s.scrollTop <= 1;
      if (!e.deltaY || !atEdge) { this.#lastFlip = e.timeStamp; return; }
      const fits = s.scrollHeight <= s.clientHeight + 2;
      if (e.timeStamp - this.#lastFlip < (fits ? 250 : 400)) return;
      this.#lastFlip = e.timeStamp;
      this.#flip(e.deltaY > 0 ? 1 : -1, e.deltaY < 0);
    }, { signal, passive: false });

    const submitPage = () => {
      const page = parsePage(this.#input.value, this.#labels, this.#doc.numPages);
      this.#stage.focus();
      if (page) void this.#goTo(page, { jump: true });
      else { toast("There's no such page in this book."); this.#updateChrome(); }
    };
    this.#input.addEventListener("focus", () => this.#input.select());
    this.#input.addEventListener("blur", () => { this.#input.value = this.#label(this.#visible[0]); });
    this.#input.addEventListener("keydown", (e) => { if (e.key === "Enter") submitPage(); });

    let typing = 0;
    this.#searchInput.addEventListener("input", () => {
      clearTimeout(typing);
      typing = window.setTimeout(() => void this.#search(this.#searchInput.value), 250);
    });
    this.#searchInput.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !this.#hits.length) return;
      const n = this.#hits.length;
      const from = this.#hits.findIndex((x) => x.page >= this.#page);
      const next = this.#current ? (this.#current.index + (e.shiftKey ? n - 1 : 1)) % n : Math.max(0, from);
      void this.#showHit(this.#hits[next], !this.#current);
    });

    this.#strip.addEventListener("click", (e) => {
      const box = this.#strip.getBoundingClientRect();
      const page = Math.floor(((e.clientX - box.left) / box.width) * this.#doc.numPages) + 1;
      void this.#goTo(Math.min(page, this.#doc.numPages), { jump: true });
    });
  }

  #key(e: KeyboardEvent) {
    if (document.querySelector("dialog[open]")) return;
    const done = (action: () => void) => { e.preventDefault(); action(); };
    if (e.key === "F11") return done(() => void this.#setFullscreen(!this.#fullscreen));
    if (e.key === "F9") return done(() => this.#toggleSidebar());
    if (e.ctrlKey && e.key.toLowerCase() === "f") return done(() => { this.#toggleSidebar(true); this.#showPanel("search"); this.#searchInput.select(); });
    if (e.altKey && e.key === "ArrowLeft") return done(() => this.#travel(this.#back, this.#forward));
    if (e.altKey && e.key === "ArrowRight") return done(() => this.#travel(this.#forward, this.#back));
    if (e.ctrlKey && (e.key === "+" || e.key === "=")) return done(() => this.#stepZoom(1));
    if (e.ctrlKey && e.key === "-") return done(() => this.#stepZoom(-1));
    if (e.ctrlKey && e.key === "0") return done(() => this.#setZoom("fit-page"));
    if (e.key === "Escape") {
      if (this.#stroke) return done(() => this.#cancelStroke());
      if ((e.target as HTMLElement).matches("input, textarea, select")) return done(() => this.#stage.focus());
      if (this.#fullscreen) return done(() => void this.#setFullscreen(false));
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if ((e.target as HTMLElement).matches("input, textarea, select")) return;

    const s = this.#stage;
    const screen = s.clientHeight * 0.9;
    const onButton = (e.target as HTMLElement).matches("button, a");
    switch (e.key) {
      case "ArrowRight": case "PageDown": return done(() => this.#flip(1));
      case "ArrowLeft": case "PageUp": return done(() => this.#flip(-1));
      case "ArrowDown": return done(() => s.scrollBy({ top: 80 }));
      case "ArrowUp": return done(() => s.scrollBy({ top: -80 }));
      case "Home": return done(() => void this.#goTo(1, { jump: true }));
      case "End": return done(() => void this.#goTo(this.#doc.numPages, { jump: true }));
      case " ":
        if (onButton) return;
        return done(() => {
          const atEnd = e.shiftKey ? s.scrollTop <= 1 : s.scrollTop + s.clientHeight >= s.scrollHeight - 2;
          if (atEnd) this.#flip(e.shiftKey ? -1 : 1, e.shiftKey);
          else s.scrollBy({ top: e.shiftKey ? -screen : screen, behavior: "smooth" });
        });
      case "b": case "B": return done(() => this.#toggleBookmark());
      case "m": case "M": return done(() => this.#toggleRead());
    }
  }
}
