import { describe, expect, it } from "vitest";
import { isNearby, isReady, leavesNetwork, needsHttpSwitch } from "../src/lib/ai";
import type { AiProvider } from "../src/lib/types";

const provider = (over: Partial<AiProvider>) =>
  ({ kind: "ollama", label: "Ollama", local: true, url: "http://localhost:11434", allowHttp: false, model: "qwen4:35b-a3b", hasKey: false, leaves: false, confirmed: null, test: null, ...over }) as AiProvider;

describe("where the clues go", () => {
  it("counts this computer and private networks as nearby", () => {
    for (const url of ["http://localhost:11434", "http://host.docker.internal:11434", "http://127.0.0.1:1234", "https://10.1.2.3", "http://172.31.0.9", "http://192.168.1.5:8080", "http://[::1]:11434", "http://[fd00::5]", "http://ollama:11434", "http://mac.local"]) {
      expect(isNearby(url), url).toBe(true);
    }
    for (const url of ["https://ai.example.com", "http://203.0.113.7:11434", "http://172.32.0.1", "http://[2001:db8::1]", "not an address"]) expect(isNearby(url), url).toBe(false);
  });

  it("says a cloud provider always leaves the network, and a local server only by its address", () => {
    expect(leavesNetwork({ local: false }, "")).toBe(true);
    expect(leavesNetwork({ local: true }, "http://localhost:11434")).toBe(false);
    expect(leavesNetwork({ local: true }, "https://ai.example.com")).toBe(true);
    // Still being typed.
    expect(leavesNetwork({ local: true }, "")).toBe(false);
  });

  it("asks for the plain HTTP switch only for another computer", () => {
    expect(needsHttpSwitch("http://192.168.1.5:11434")).toBe(true);
    expect(needsHttpSwitch("https://192.168.1.5:11434")).toBe(false);
    for (const url of ["http://localhost:11434", "http://127.0.0.1:11434", "http://[::1]:11434", "http://host.docker.internal:11434", "http"]) expect(needsHttpSwitch(url), url).toBe(false);
  });
});

describe("a provider that can be asked", () => {
  it("has a model, an address or a key, and a confirmation when the clues leave", () => {
    expect(isReady(undefined)).toBe(false);
    expect(isReady(provider({}))).toBe(true);
    expect(isReady(provider({ model: "" }))).toBe(false);
    expect(isReady(provider({ url: "" }))).toBe(false);
    const cloud = { kind: "anthropic", local: false, url: "", leaves: true } as const;
    expect(isReady(provider({ ...cloud }))).toBe(false);
    expect(isReady(provider({ ...cloud, hasKey: true }))).toBe(false);
    expect(isReady(provider({ ...cloud, hasKey: true, confirmed: { at: "2026-12-26T00:00:00.000Z", by: "admin" } }))).toBe(true);
  });
});
