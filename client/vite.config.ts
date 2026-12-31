import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/** The version of a package this build bundles. Empty when it is not installed. */
function bundledVersion(name: string): string {
  try {
    return (JSON.parse(readFileSync(new URL(`node_modules/${name}/package.json`, import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "";
  }
}

export default defineConfig({
  plugins: [react()],
  // The About pop-up names it (src/lib/about.ts).
  define: { NERDPOLL_THREE_VERSION: JSON.stringify(bundledVersion("three")) },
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
    // The guides (src/lib/docs.ts) are outside this folder. Name them, never the whole repository: data/ holds the secret key.
    fs: { allow: [".", "../docs", "../README.md", "../CHANGELOG.md", "../SECURITY.md"] },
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
