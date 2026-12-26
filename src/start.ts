// The reader and the desktop widget share one page; the window's name tells them apart.
import { getCurrentWindow } from "@tauri-apps/api/window";

if (getCurrentWindow().label === "widget") void import("./widget.ts");
else void import("./main.ts");
