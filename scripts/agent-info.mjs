// Prints the SHA-256 of the polling agent's file as this NerdPoll image makes
// it. The release workflow compares the two images with it.
import { readFileSync } from "node:fs";

const { AgentPackage, findRuntime } = await import("/app/server/dist/agent/package.js");
const { version } = JSON.parse(readFileSync("/app/package.json", "utf8"));
const info = await new AgentPackage({ version, runtime: findRuntime("/app", "docker"), app: "/app", dist: "/app/server/dist" }).info();
process.stdout.write(`${info.sha256}\n`);
