// The browser acceptance gate. Each test is one row of docs/acceptance.md,
// named by its ID; scripts/check-acceptance.mjs fails when a row has no test.
// The lab (server/test/lab.ts) is the server: synthetic devices, a fake
// NerdGram on loopback, and nothing sent on the network.
import { readdirSync, readFileSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { BASE_URL, LAB_NERDGRAM_PORT, LAB_PORT } from "./tests/ports.js";

// CI runs the full set as several groups at once, each on a computer and a lab
// of its own. groups.json names the first file of each group; a group goes on to
// the next one's, in the order the files run, so every file is in exactly one.
// Without E2E_GROUP, all of them run.
const { starts } = JSON.parse(readFileSync(new URL("groups.json", import.meta.url), "utf8")) as { starts: string[] };
const group = process.env.E2E_GROUP ? Number(process.env.E2E_GROUP) : null;
if (group !== null && !(Number.isInteger(group) && group >= 1 && group <= starts.length)) throw new Error(`E2E_GROUP is 1 to ${starts.length}.`);
const groupOf = (file: string) => Math.max(1, starts.filter((start) => start <= file).length);
const files = readdirSync(new URL("tests/", import.meta.url)).filter((file) => file.endsWith(".spec.ts") && file !== "first-run.spec.ts");
const inGroup = files.filter((file) => group === null || groupOf(file) === group).map((file) => `**/${file}`);

export default defineConfig({
  testDir: "tests",
  // One lab, one browser at a time: rows build on what earlier rows created.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  // A row that fails is a bug. No retries hide a flaky one.
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1280, height: 800 },
    trace: "off",
    screenshot: "only-on-failure",
    actionTimeout: 10_000,
  },
  projects: [
    // First run on an empty lab: sign-in, the forced password change, the empty dashboard.
    { name: "first-run", testMatch: /first-run\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
    {
      name: "app",
      testMatch: inGroup,
      dependencies: ["first-run"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 }, storageState: ".auth/admin.json" },
    },
  ],
  webServer: {
    command: "npm run lab --prefix ../server",
    url: `${BASE_URL}/api/health`,
    env: { LAB_PORT: String(LAB_PORT), LAB_NERDGRAM_PORT: String(LAB_NERDGRAM_PORT) },
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
