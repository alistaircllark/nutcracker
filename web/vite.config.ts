import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The site and the API run on the same laptop: the browser talks to :5173 and Vite passes /api to :8787.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: { port: 5173, strictPort: true, proxy: { "/api": "http://127.0.0.1:8787" }, fs: { allow: [".."] } },
  // On stage, serve the built site (vite build, then vite preview): a file changing mid-demo can't reload the page.
  preview: { port: 5173, strictPort: true, proxy: { "/api": "http://127.0.0.1:8787" } },
  build: { outDir: "dist", chunkSizeWarningLimit: 1200 },
});
