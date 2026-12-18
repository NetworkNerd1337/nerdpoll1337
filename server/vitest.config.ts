import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 20000,
    hookTimeout: 20000,
    // node:sqlite prints an ExperimentalWarning on Node 22 and 24.
    execArgv: ["--disable-warning=ExperimentalWarning"],
  },
});
