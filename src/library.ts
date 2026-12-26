import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import { api, type Book, type Kind } from "./api.ts";
import { describeBook } from "./pdf.ts";
import { percentRead } from "./text.ts";
import { choice, h, modal, toast } from "./ui.ts";

const PDF_FILTER = [{ name: "PDF", extensions: ["pdf"] }];
const covers = new Map<number, string>();

async function coverUrl(book: Book): Promise<string> {
  let url = covers.get(book.id);
  if (!url) {
    url = URL.createObjectURL(new Blob([await api.cover(book.id)], { type: "image/jpeg" }));
    covers.set(book.id, url);
  }
  return url;
}

function cover(book: Book): HTMLElement {
  const el = h("div", { className: "cover" }, h("span", {}, book.title));
  if (book.hasCover) {
    coverUrl(book).then((src) => el.replaceChildren(h("img", { src, alt: "" })), () => {});
  }
  return el;
}

const percent = (b: Book) => percentRead(b.readCount, b.pageCount);

function progress(book: Book): HTMLElement {
  return h("div", { className: "progress" }, h("i", { style: `width:${percent(book)}%` }));
}

export async function locate(book: Book): Promise<boolean> {
  const path = await pickFiles({ title: `Find "${book.title}"`, filters: PDF_FILTER });
  if (typeof path !== "string") return false;
  try {
    await api.relocate(book.id, path);
    return true;
  } catch (e) {
    toast(String(e), true);
    return false;
  }
}

export class LibraryView {
  readonly el = h("div", { className: "library" });
  #books: Book[] = [];
  #filter = "";
  #shelf = h("div", {});
  #openBook: (id: number) => void;

  constructor(openBook: (id: number) => void) {
    this.#openBook = openBook;
    this.el.append(
      h("header", {},
        h("h1", {}, "Library"),
        h("input", {
          type: "search", placeholder: "Filter by title or author", "aria-label": "Filter books",
          onInput: (e: Event) => { this.#filter = (e.target as HTMLInputElement).value.toLowerCase(); this.#draw(); },
        }),
        h("button", { title: "Show the books you're reading on your desktop", onClick: () => this.#widgetOptions() }, "Desktop widget"),
        h("button", { className: "primary", onClick: () => this.add() }, "Add PDFs")),
      this.#shelf);
  }

  /** Which books the desktop widget shows, and what opens with Windows. */
  async #widgetOptions() {
    try {
      const startup = await api.startup();
      const tick = (checked: boolean, label: string) => {
        const box = h("input", { type: "checkbox", checked });
        return { box, el: h("label", { className: "tick" }, box, h("span", {}, label)) };
      };
      const books = this.#books.map((b) => ({ id: b.id, ...tick(b.inWidget, `${b.title} (${percent(b)}%)`) }));
      const widget = tick(startup.widget, "Open the widget when Windows starts");
      const reader = tick(startup.reader, "Open the library when Windows starts");
      const answer = await modal("Desktop widget",
        [h("p", {}, "The widget shows up to three books. Tick the ones you want, or none to see the three you're furthest along in."),
         h("div", { className: "ticks" }, ...books.map((b) => b.el)),
         h("p", { className: "muted" }, "If you tick more than three, the three furthest along are shown."),
         widget.el, reader.el],
        [choice("Save and show widget", "show", "primary"), choice("Save", "save"), choice("Cancel", "")]);
      if (!answer) return;
      await api.setWidgetBooks(books.filter((b) => b.box.checked).map((b) => b.id));
      await api.setStartup({ widget: widget.box.checked, reader: reader.box.checked });
      if (answer === "show") {
        await api.showWidget();
        toast("The widget is on your desktop, behind your open windows.");
      }
      await this.refresh();
    } catch (e) {
      toast(String(e), true);
    }
  }

  async refresh() {
    try {
      this.#books = await api.list();
      this.#draw();
    } catch (e) {
      this.#shelf.replaceChildren(h("div", { className: "empty" }, h("h2", {}, "The library can't be shown"), h("p", {}, String(e))));
    }
  }

  async add(paths?: string[]) {
    const chosen = paths ?? (await pickFiles({ multiple: true, title: "Add PDFs", filters: PDF_FILTER })) ?? [];
    let added = 0;
    for (const path of chosen) {
      try {
        const book = await api.import(path);
        added++;
        if (!book.pageCount) {
          await describeBook(book).catch((e) => {
            if (e?.name !== "PasswordException") toast(`"${book.title}" was added, but couldn't be read: ${e?.message ?? e}`, true);
          });
        }
        await this.refresh();
      } catch (e) {
        toast(`${path.split(/[\\/]/).pop()}: ${e}`, true);
      }
    }
    if (added) toast(added === 1 ? "Book added" : `${added} books added`);
  }

  #draw() {
    if (!this.#books.length) {
      this.#shelf.replaceChildren(h("div", { className: "empty" },
        h("h2", {}, "No books yet"),
        h("p", {}, "Drop PDF files here, or choose them from your computer."),
        h("button", { className: "primary", onClick: () => this.add() }, "Add PDFs")));
      return;
    }
    const shown = this.#books.filter((b) => `${b.title} ${b.author}`.toLowerCase().includes(this.#filter));
    const last = this.#filter ? undefined : this.#books.find((b) => b.lastOpenedAt);
    this.#shelf.replaceChildren(
      ...(last ? [this.#resume(last)] : []),
      shown.length
        ? h("div", { className: "grid" }, ...shown.map((b) => this.#card(b)))
        : h("p", { className: "empty" }, "No books match that filter."));
  }

  #resume(book: Book) {
    return h("section", { className: "resume" },
      cover(book),
      h("div", {},
        h("h2", {}, book.title),
        book.author && h("p", {}, book.author),
        h("p", { className: "muted" }, `Page ${book.currentPage} of ${book.pageCount} · ${percent(book)}% read`),
        progress(book),
        h("button", { className: "primary", onClick: () => this.#openBook(book.id) }, "Continue reading")));
  }

  #card(book: Book) {
    return h("article", { className: "card" },
      h("button", { className: "open", title: book.title, onClick: () => this.#openBook(book.id) },
        cover(book),
        h("strong", {}, book.title),
        h("span", { className: "muted" }, book.author || (book.kind === "fiction" ? "Fiction" : "Academic"))),
      progress(book),
      h("div", { className: "row muted" },
        h("span", {}, book.readCount ? `${percent(book)}% read` : "Not started"),
        h("button", { className: "quiet", "aria-label": `Edit ${book.title}`, onClick: () => this.#edit(book) }, "Edit")));
  }

  async #edit(book: Book) {
    const title = h("input", { value: book.title, required: true });
    const author = h("input", { value: book.author });
    const kind = h("select", {}, h("option", { value: "academic" }, "Academic"), h("option", { value: "fiction" }, "Fiction"));
    kind.value = book.kind;
    const cancel = h("button", { type: "submit", value: "", formNoValidate: true }, "Cancel");
    const remove = h("button", { type: "submit", value: "remove", className: "danger", formNoValidate: true }, "Remove…");
    const answer = await modal("Edit book",
      [h("label", {}, "Title", title), h("label", {}, "Author", author),
       h("label", {}, "Reading mode", kind),
       h("p", { className: "muted" }, "Academic keeps the contents, search and notes at hand. Fiction hides everything but the page.")],
      [choice("Save", "save", "primary"), cancel, remove]);
    try {
      if (answer === "save") {
        await api.setDetails(book.id, title.value, author.value);
        if (kind.value !== book.kind) await api.setKind(book.id, kind.value as Kind);
      } else if (answer === "remove") {
        const sure = await modal(`Remove "${book.title}"?`,
          [h("p", {}, "Its progress, bookmarks and notes will be deleted. The PDF file stays where it is.")],
          [choice("Keep book", ""), choice("Remove from library", "yes", "danger")]);
        if (sure !== "yes") return;
        await api.remove(book.id);
        const url = covers.get(book.id);
        if (url) URL.revokeObjectURL(url);
        covers.delete(book.id);
      }
    } catch (e) {
      toast(String(e), true);
    }
    await this.refresh();
  }
}
