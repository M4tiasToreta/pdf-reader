// Abre o app compilado com dados temporários, adiciona um PDF, abre-o e tira uma captura.
// Uso: node context/dirigir-app.mjs livro.pdf captura.png
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [pdf, png] = process.argv.slice(2);
if (!pdf || !png) throw new Error("uso: node context/dirigir-app.mjs livro.pdf captura.png");
const exe = process.env.APP_EXE ?? resolve(import.meta.dirname, "../src-tauri/target/release/pdf-reader.exe");
const temp = mkdtempSync(join(tmpdir(), "pdf-reader-"));
const port = 9400 + Math.floor(Math.random() * 500);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = spawn(exe, [], {
  env: {
    ...process.env,
    PDF_READER_DATA_DIR: join(temp, "dados"), // nunca a biblioteca real
    WEBVIEW2_USER_DATA_FOLDER: join(temp, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  },
});

try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(250);
    page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === "page"), () => null);
  }
  if (!page) throw new Error("o app não respondeu");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  let last = 0;
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { waiting.get(m.id)(m.result); waiting.delete(m.id); }
    else if (m.method === "Runtime.exceptionThrown") console.error("erro na página:", m.params.exceptionDetails.exception?.description);
  };
  const send = (method, params = {}) => new Promise((ok) => { waiting.set(++last, ok); ws.send(JSON.stringify({ id: last, method, params })); });
  /** Executa JavaScript na janela do app. */
  const run = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  const until = async (expression, ms = 15000) => {
    for (let t = 0; t < ms; t += 100) { if (await run(expression)) return; await sleep(100); }
    throw new Error(`tempo esgotado: ${expression}`);
  };
  await send("Runtime.enable");

  await until(`!!document.querySelector('.library .empty')`);
  // Simula soltar o arquivo na janela.
  const drop = { event: "tauri://drag-drop", payload: { paths: [resolve(pdf)], position: { x: 1, y: 1 } } };
  await run(`window.__TAURI_INTERNALS__.invoke("plugin:event|emit", ${JSON.stringify(drop)})`);
  await until(`!!document.querySelector('.card img')`);
  await run(`document.querySelector('.card .open').click()`);
  await until(`!!document.querySelector('.page canvas')`);
  await sleep(500);

  // Acrescente aqui os passos do que você mudou.

  writeFileSync(png, Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  console.log("captura salva em", png);
  ws.close();
  execFileSync("taskkill", ["/PID", String(app.pid)], { stdio: "ignore" }); // fecha como o X da janela
  for (let i = 0; i < 50 && app.exitCode === null; i++) await sleep(100);
  console.log("fechou normalmente:", app.exitCode === 0);
} finally {
  if (app.exitCode === null) app.kill();
  await sleep(500);
  try { rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { console.warn("pasta temporária não removida:", temp); }
}
