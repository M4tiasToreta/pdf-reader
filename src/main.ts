import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, saved } from "./api.ts";
import { LibraryView, locate } from "./library.ts";
import { Reader } from "./reader.ts";
import { choice, h, modal, toast } from "./ui.ts";

const app = document.getElementById("app")!;
const library = new LibraryView((id) => void openBook(id));
let reader: Reader | null = null;
let openId: number | null = null;
let busy = false;

function setTitle(title: string) {
  getCurrentWindow().setTitle(title).catch(() => {});
}

async function showLibrary() {
  if (reader) {
    await reader.close();
    await saved();
    reader = null;
    openId = null;
  }
  setTitle("PDF Reader");
  await library.refresh();
  app.replaceChildren(library.el);
}

/** Makes sure the PDF is still where it was, helping to fix it if not. */
async function fileReady(id: number): Promise<boolean> {
  const book = (await api.list()).find((b) => b.id === id);
  if (!book) return false;
  const state = await api.checkFile(id);
  if (state === "missing") {
    const answer = await modal("The PDF has moved",
      [h("p", {}, `"${book.title}" is no longer at:`), h("p", { className: "path" }, book.path), h("p", {}, "Your progress is safe. Show me where the file is now to carry on.")],
      [choice("Find the file", "find", "primary"), choice("Cancel", "")]);
    return answer === "find" && (await locate(book));
  }
  if (state === "changed") {
    const answer = await modal("The PDF has changed",
      [h("p", {}, `"${book.title}" was saved again since you added it, for example with annotations. If it's still the same book, your progress carries over.`)],
      [choice("Keep my progress", "keep", "primary"), choice("Cancel", "")]);
    if (answer !== "keep") return false;
    await api.acceptChanged(id);
  }
  return true;
}

async function openBook(id: number) {
  if (busy) return;
  busy = true;
  try {
    if (!(await fileReady(id))) return;
    const data = await api.open(id);
    reader = await Reader.open(data, () => void showLibrary());
    openId = id;
    app.replaceChildren(reader.el);
    setTitle(data.book.title);
    await reader.start();
  } catch (e: any) {
    if (e !== "cancelled") toast(`Couldn't open the book: ${e?.message ?? e}`, true);
  } finally {
    busy = false;
  }
}

void getCurrentWebview().onDragDropEvent(({ payload }) => {
  document.body.classList.toggle("dropping", !reader && (payload.type === "enter" || payload.type === "over"));
  if (payload.type === "drop" && !reader) void library.add(payload.paths);
});

// Write the last position and any half-typed note before the window goes away.
void getCurrentWindow().onCloseRequested(async () => {
  try {
    reader?.flush();
    await Promise.race([saved(), new Promise((r) => setTimeout(r, 3000))]);
  } catch (e) {
    console.error(e);
  }
});

/** From the desktop widget. */
async function openFromOutside(id: number) {
  if (busy || document.querySelector("dialog[open]") || (reader && openId === id)) return;
  if (reader) await showLibrary();
  await openBook(id);
}
void listen<number>("open-book", ({ payload }) => void openFromOutside(payload));

void showLibrary().then(async () => {
  const id = await api.startupBook();
  if (id !== null) await openFromOutside(id);
});
