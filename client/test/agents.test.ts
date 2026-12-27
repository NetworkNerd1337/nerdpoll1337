import { describe, expect, it } from "vitest";
import { agentSettings, agentState, allCommands, EMPTY_AGENT, masterByName, megabytes, replaceInDocker, replaceOnSwitch } from "../src/lib/agents";

describe("the Polling agents card (#208)", () => {
  it("reads the form: the address with its prefix, and a VLAN only on the application port", () => {
    const form = { ...EMPTY_AGENT, name: " branch-sw1 ", vlan: "10", address: "192.0.2.50/27 ", gateway: "192.0.2.33" };
    expect(agentSettings(form)).toEqual({ name: "branch-sw1", port: "app", vlan: 10, address: "192.0.2.50", prefix: 27, gateway: "192.0.2.33", dns: "", allowUnsigned: false, save: true });
    expect(agentSettings({ ...form, port: "management", address: "192.0.2.50" })).toMatchObject({ vlan: null, prefix: 24 });
  });
  it("knows when the agents need a DNS server to find the master", () => {
    expect(masterByName("poller1.example.com:8791")).toBe(true);
    expect(masterByName("192.0.2.10:8791")).toBe(false);
  });
  it("says how an agent stands: the work on the switch before its node", () => {
    const node = { id: "a", name: "sw", state: "online" as const };
    const at = (change: object) => agentState({ status: "installed", action: "install", outdated: false, node, ...change }).label;
    expect(at({})).toBe("Online");
    expect(at({ status: "working", action: "remove" })).toBe("Removing");
    expect(at({ status: "failed", action: "update", outdated: true })).toBe("Not updated");
    expect(at({ outdated: true, node: { ...node, state: "version" } })).toBe("Update it");
    expect(at({ node: { ...node, state: "offline" } })).toBe("Offline");
    expect(at({ node: null })).toBe("Not in the cluster");
  });
  it("counts megabytes, and joins the commands to paste", () => {
    expect(megabytes(144_509_440)).toBe("144.5 MB");
    expect(allCommands([{ commands: ["configure terminal", "iox"] }, { commands: ["end"] }])).toBe("configure terminal\niox\nend");
  });
  it("writes the commands to update an agent installed by hand, each option within what IOS XE takes", () => {
    const token = `npj_${"a1B2".repeat(80)}`;
    const typed = replaceOnSwitch("branch-sw1", token, "nerdpoll-agent-1.2.0-amd64.tar").split("\n");
    const options = typed.flatMap((line) => /^ {2}run-opts (\d+) "(.*)"$/.exec(line)?.[2] ?? []);
    expect(typed.filter((line) => line.startsWith("  run-opts")).map((line) => line.split(" ")[3])).toEqual(options.map((_, i) => String(i + 1)));
    expect(Math.max(...options.map((option) => option.length))).toBeLessThanOrEqual(235);
    expect(options.slice(0, 2)).toEqual(["-v $(APP_DATA):/data", "-e NERDPOLL_NODE_NAME=branch-sw1"]);
    expect(options.slice(2).map((option) => option.replace(/^-e NERDPOLL_JOIN_\d=/, "")).join("")).toBe(token);
    expect(typed.indexOf("app-hosting uninstall appid nerdpoll")).toBeLessThan(typed.indexOf("app-hosting install appid nerdpoll package usbflash1:nerdpoll-agent-1.2.0-amd64.tar"));
    const docker = replaceInDocker("branch-sw1", token, "nerdpoll-agent-1.2.0-amd64.tar", "nerdpoll-agent:1.2.0");
    expect(docker).toMatch(/^docker load -i nerdpoll-agent-1\.2\.0-amd64\.tar\ndocker rm -f nerdpoll-agent\ndocker run .* nerdpoll-agent:1\.2\.0$/);
  });
});
