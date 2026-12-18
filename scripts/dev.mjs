// Run the API server (tsx watch, port 8790) and the Vite client (port 5174)
// together for development. Node built-ins only, so it needs no extra
// dependency. Ctrl+C stops both.
//
//   npm run dev
//
// Open http://localhost:5174. Vite proxies /api to the server.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const parts = [
  { name: "server", color: 34 },
  { name: "client", color: 35 },
];

const missing = parts.filter((part) => !existsSync(join(root, part.name, "node_modules")));
if (missing.length > 0) {
  console.error(`Install dependencies first: ${missing.map((part) => `npm ci --prefix ${part.name}`).join(" && ")}`);
  process.exit(1);
}

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const children = [];
let stopping = false;

function prefixLines(name, color, stream, target) {
  const label = useColor ? `\u001b[${color}m[${name}]\u001b[0m ` : `[${name}] `;
  let pending = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) target.write(`${label}${line}\n`);
  });
  stream.on("end", () => {
    if (pending) target.write(`${label}${pending}\n`);
  });
}

function stopAll(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null) child.kill("SIGTERM");
  }
  const force = setTimeout(() => {
    for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    process.exit(code);
  }, 5000);
  force.unref();
  Promise.all(children.map((child) => (child.exitCode === null ? new Promise((done) => child.once("exit", done)) : null))).then(() =>
    process.exit(code),
  );
}

for (const part of parts) {
  const child = spawn("npm", ["run", "dev", "--prefix", part.name], {
    cwd: root,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    // npm is npm.cmd on Windows, which needs a shell to start.
    shell: process.platform === "win32",
  });
  prefixLines(part.name, part.color, child.stdout, process.stdout);
  prefixLines(part.name, part.color, child.stderr, process.stderr);
  child.on("exit", (code, signal) => {
    if (stopping) return;
    console.error(`[${part.name}] exited (${signal ?? code}). Stopping the other process.`);
    stopAll(code === 0 ? 0 : 1);
  });
  children.push(child);
}

process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
