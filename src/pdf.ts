import {
  getDocument, GlobalWorkerOptions, PasswordResponses, PDFDataRangeTransport, type PDFDocumentProxy,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api, type Book } from "./api.ts";
import { askPassword } from "./ui.ts";

GlobalWorkerOptions.workerSrc = workerUrl;
const asset = (dir: string) => new URL(`/pdfjs/${dir}/`, location.href).href;

/** Feeds PDF.js only the parts of the file it asks for. */
class DiskRange extends PDFDataRangeTransport {
  #id: number;
  #fail: (e: unknown) => void;
  constructor(book: Book, fail: (e: unknown) => void) {
    super(book.size, null);
    this.#id = book.id;
    this.#fail = fail;
  }
  override requestDataRange(begin: number, end: number) {
    api.readRange(this.#id, begin, end).then(
      (bytes) => this.onDataRange(begin, new Uint8Array(bytes)),
      (e) => this.#fail(e),
    );
  }
}

export interface LoadedPdf { doc: PDFDocumentProxy; close: () => void }

/** With `interactive` off, a protected PDF fails instead of asking for its password. */
export async function loadPdf(book: Book, interactive: boolean, onReadError: (e: unknown) => void): Promise<LoadedPdf> {
  let fail!: (e: unknown) => void;
  const broken = new Promise<never>((_, reject) => (fail = reject));
  broken.catch(() => {});
  const task = getDocument({
    range: new DiskRange(book, (e) => { fail(e); onReadError(e); }),
    rangeChunkSize: 256 * 1024,
    disableAutoFetch: true,
    disableStream: true,
    cMapUrl: asset("cmaps"),
    standardFontDataUrl: asset("standard_fonts"),
    wasmUrl: asset("wasm"),
    iccUrl: asset("iccs"),
  });
  const close = () => void task.destroy();
  if (interactive) {
    task.onPassword = async (retry: (password: string) => void, reason: number) => {
      const password = await askPassword(book.title, reason === PasswordResponses.INCORRECT_PASSWORD);
      if (password === null) { fail("cancelled"); close(); } else retry(password);
    };
  }
  try {
    return { doc: await Promise.race([task.promise, broken]), close };
  } catch (e) {
    close();
    throw e;
  }
}

/** Fills in what only the PDF itself knows: page count, title, author and cover. */
export async function describeBook(book: Book): Promise<void> {
  const { doc, close } = await loadPdf(book, false, () => {});
  try {
    await api.setPageCount(book.id, doc.numPages);
    const info = (await doc.getMetadata()).info as { Title?: string; Author?: string };
    const title = info.Title?.trim() ?? "";
    // Many PDFs carry a leftover file name here; the real file name is better than that.
    const useful = title.length > 3 && !/^(microsoft word|untitled|sem título)|\.(docx?|pdf|dvi|tex|indd|qxd|rtf)$/i.test(title);
    await api.setDetails(book.id, useful ? title : book.title, info.Author?.trim() ?? "");

    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 360 / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = Math.min(viewport.height, 720);
    await page.render({ canvas, viewport }).promise;
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    if (blob) await api.setCover(book.id, new Uint8Array(await blob.arrayBuffer()));
  } finally {
    close();
  }
}
