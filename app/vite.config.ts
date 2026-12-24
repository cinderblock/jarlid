import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { WORLD_FILES, findWorlds } from "./src/visualizer-source";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  // Where each visualizer world is in the source, for the link on its name.
  define: {
    __WORLD_SOURCES__: JSON.stringify(
      findWorlds(WORLD_FILES.map(file => ({ file, text: readFileSync(`src/${file}`, "utf8") })))
    ),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // Two pages: the app, and the visualizer's own window (opened by Rust, see visualizer.rs).
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        visualizer: "visualizer.html",
      },
    },
  },
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
