// PDF.js needs these at runtime: character maps, fallback fonts, and the
// image decoders that scanned books rely on.
import { cpSync, existsSync, mkdirSync } from "node:fs";
mkdirSync("public/pdfjs", { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  const from = `node_modules/pdfjs-dist/${dir}`;
  if (existsSync(from)) cpSync(from, `public/pdfjs/${dir}`, { recursive: true });
}
