import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

export default defineConfig({
  root: here,
  base: "./",
  plugins: [react()],
  build: {
    // Static production output.
    outDir: resolve(here, "dist"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    fs: {
      // The browser bundle imports the shared catalog schema from src/web-catalog/.
      allow: [projectRoot],
    },
  },
});
