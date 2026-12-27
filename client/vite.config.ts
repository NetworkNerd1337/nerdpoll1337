import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    sourcemap: false,
    // The server's CSP allows no inline script. Keep every asset a file.
    assetsInlineLimit: 0,
  },
  server: {
    // Loopback only.
    host: "localhost",
    port: 5174,
    proxy: {
      // The API binds 127.0.0.1. Keep the Host header so the API's same-origin check
      // sees the page's own origin (localhost:5174) on both Origin and Host.
      "/api": { target: "http://127.0.0.1:8790", changeOrigin: false },
    },
  },
  test: {
    environment: "node",
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    // look.test.ts reads the stylesheet's text.
    css: { include: [/index\.css/] },
  },
});
