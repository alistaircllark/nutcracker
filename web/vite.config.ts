import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The site and the API run on the same laptop: the browser talks to :5173 and Vite passes /api to :8787.
// NC_API and NC_WEB_PORT point a second copy at another server (remember that server's NC_ALLOWED_ORIGINS).
const api = process.env.NC_API ?? "http://127.0.0.1:8787";
const port = Number(process.env.NC_WEB_PORT ?? 5173);

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: { port, strictPort: true, proxy: { "/api": api }, fs: { allow: [".."] } },
  // On stage, serve the built site (vite build, then vite preview): a file changing mid-demo can't reload the page.
  preview: { port, strictPort: true, proxy: { "/api": api } },
  build: { outDir: "dist", chunkSizeWarningLimit: 1200 },
});
