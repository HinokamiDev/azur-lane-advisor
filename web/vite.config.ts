import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { accountApiPlugin } from "../src/web-api/plugin.ts";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

export default defineConfig({
  root: here,
  base: "./",
  // Local-first: bind to localhost only, in both dev and preview.
  server: {
    host: "localhost",
    fs: {
      // The browser bundle imports the shared schemas from src/web-catalog and src/web-api.
      allow: [projectRoot],
    },
  },
  preview: {
    host: "localhost",
  },
  plugins: [react(), accountApiPlugin(projectRoot)],
  build: {
    outDir: resolve(here, "dist"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
