import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  // WebView2 is always recent; older CSS targets would break light-dark().
  build: { target: "es2023", cssTarget: "chrome130", chunkSizeWarningLimit: 2000 },
});
