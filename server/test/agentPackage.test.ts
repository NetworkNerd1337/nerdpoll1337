import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AgentPackage, findRuntime, importsOf, RUNTIME_FILES } from "../src/agent/package.js";
import { REPO_ROOT } from "../src/config.js";
import { fakeRuntime, strippedDist, testPackage } from "./agentRuntime.js";

type File = { name: string; type: string; mode: number; data: Buffer };

/** Read a tar as Docker does: checksums, then names and contents. */
function untar(tar: Buffer): File[] {
  const files: File[] = [];
  let at = 0;
  for (; tar[at] !== 0; ) {
    const block = Buffer.from(tar.subarray(at, at + 512));
    const text = (from: number, length: number) => block.subarray(from, from + length).toString("utf8").replace(/\0.*$/s, "");
    const sum = parseInt(text(148, 8), 8);
    block.fill(32, 148, 156);
    expect(block.reduce((total, byte) => total + byte, 0)).toBe(sum);
    expect(text(257, 6)).toBe("ustar");
    const size = parseInt(text(124, 12), 8);
    const prefix = text(345, 155);
    files.push({ name: prefix ? `${prefix}/${text(0, 100)}` : text(0, 100), type: text(156, 1), mode: parseInt(text(100, 8), 8), data: tar.subarray(at + 512, at + 512 + size) });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  expect(tar.length - at).toBe(1024);
  return files;
}

const read = async (file: AgentPackage) => {
  const pieces: Buffer[] = [];
  for await (const piece of file.stream()) pieces.push(piece);
  return Buffer.concat(pieces);
};
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

describe("the polling agent's file (#205)", () => {
  it("is an image archive in the layout older Docker versions read, with the size and SHA-256 it is shown with", async () => {
    const file = testPackage("9.9.9");
    const info = await file.info();
    const tar = await read(file);
    expect(info).toEqual({ name: "nerdpoll-agent-9.9.9-amd64.tar", image: "nerdpoll-agent:9.9.9", version: "9.9.9", arch: "amd64", size: tar.length, sha256: sha(tar) });
    // The same bytes each time, from another object too.
    expect(sha(await read(file))).toBe(info.sha256);
    expect((await new AgentPackage({ version: "9.9.9", runtime: fakeRuntime(), app: REPO_ROOT, dist: strippedDist() }).info()).sha256).toBe(info.sha256);

    const files = new Map(untar(tar).map((each) => [each.name, each]));
    const [manifest] = JSON.parse(files.get("manifest.json")!.data.toString()) as { Config: string; RepoTags: string[]; Layers: string[] }[];
    expect(manifest!.RepoTags).toEqual(["nerdpoll-agent:9.9.9"]);
    expect(manifest!.Layers).toHaveLength(1);
    const layer = files.get(manifest!.Layers[0]!)!.data;
    const folder = manifest!.Layers[0]!.replace("/layer.tar", "");
    expect(manifest!.Layers[0]).toMatch(/^[0-9a-f]{64}\/layer\.tar$/);
    // Docker 18.03 on IOS XE before 17.8 needs these three, and an OCI layout has none of them.
    expect(files.get(`${folder}/VERSION`)!.data.toString()).toBe("1.0");
    expect(JSON.parse(files.get(`${folder}/json`)!.data.toString())).toMatchObject({ id: folder });
    expect(JSON.parse(files.get("repositories")!.data.toString())).toEqual({ "nerdpoll-agent": { "9.9.9": folder } });

    const config = files.get(manifest!.Config)!.data;
    expect(manifest!.Config).toBe(`${sha(config)}.json`);
    expect(JSON.parse(config.toString())).toMatchObject({ architecture: "amd64", os: "linux", rootfs: { diff_ids: [`sha256:${sha(layer)}`] }, config: { Entrypoint: expect.arrayContaining(["/app/server/dist/agent/main.js"]), Volumes: { "/data": {} } } });
    expect(JSON.parse(config.toString()).config).not.toHaveProperty("ExposedPorts");
  });

  it("holds the agent and what it needs, and nothing else of NerdPoll", async () => {
    const all = untar(await read(testPackage()));
    const layer = untar(all.find(({ name }) => name.endsWith("layer.tar"))!.data);
    const names = layer.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    for (const path of RUNTIME_FILES) expect(names).toContain(path.slice(1));
    expect(layer.find(({ name }) => name === "usr/local/bin/node")!.mode).toBe(0o755);
    expect(layer.find(({ name }) => name === "lib64/ld-linux-x86-64.so.2")!.mode).toBe(0o755);
    expect(names).toEqual(expect.arrayContaining(["bin/sh", "data/", "tmp/", "app/package.json", "app/LICENSE", "app/server/dist/agent/main.js", "app/server/dist/cluster/service.js", "app/server/dist/discovery/poller.js", "app/server/node_modules/ssh2/package.json", "app/server/node_modules/net-snmp/package.json"]));
    // No web interface, API, accounts' routes, cloud SDKs, AI, or installer.
    expect(names.filter((name) => /app\/client|server\/dist\/(app|routes|context|index)\.js|server\/dist\/(cloud|ai|mcp|consumers|users|openapi)\/|server\/dist\/agent\/(package|installer|session|routes)|node_modules\/(express|@aws-sdk|@azure|@google-cloud)\//.test(name))).toEqual([]);
    expect(names.filter((name) => /\.(ts|map)$|\.env|\.pem$|\.key$/.test(name))).toEqual([]);
    expect(JSON.parse(layer.find(({ name }) => name === "app/package.json")!.data.toString()).version).toBe("0.0.0-test");
  });

  it("follows the agent's imports to the packages it uses", () => {
    const { packages } = importsOf(join(strippedDist(), "agent", "main.js"));
    expect(packages).toEqual(["@grpc/grpc-js", "net-snmp", "protobufjs", "ssh2", "zod"]);
  });

  it("is made of the same runtime files as the image for ARM carries", () => {
    const stage = readFileSync(join(REPO_ROOT, "Dockerfile"), "utf8").split("AS agent-runtime\n")[1]!.split("\n\n")[0]!;
    const copied: string[] = [];
    for (const line of stage.replace(/\\\n\s*/g, "").split("\n")) {
      const parts = line.replace(/^COPY --from=agent-node\s+/, "").split(/\s+/);
      const target = parts.pop()!;
      for (const each of parts) {
        expect(`${target}${each.split("/").pop()}`, "each file keeps its place").toBe(each);
        copied.push(each);
      }
    }
    expect(copied.sort()).toEqual([...RUNTIME_FILES].sort());
  });

  it("says what to do where it cannot be made", async () => {
    const dist = join(REPO_ROOT, "server", "no-such-folder");
    await expect(new AgentPackage({ version: "1.0.0", runtime: null, app: REPO_ROOT, dist }).info()).rejects.toThrow("docker build --target agent-runtime --output agent-runtime .");
    await expect(new AgentPackage({ version: "1.0.0", runtime: fakeRuntime(), app: REPO_ROOT, dist }).info()).rejects.toThrow("npm run build");
    expect(findRuntime(dist, "docker", "x64")).toBe("/");
    expect(findRuntime(dist, "docker", "arm64")).toBeNull();
    expect(findRuntime(dist, "node", "x64")).toBeNull();
  });
});
