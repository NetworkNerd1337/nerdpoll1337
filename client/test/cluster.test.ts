import { describe, expect, it } from "vitest";
import { accountsText, contactText, copyText, cryptoFrom, dockerMaster, dockerSlave, haNote, jobsText, nowText, onlineText, pollersText, polls, removeQuestion, roleText, skewText, slaveHasPage, tokenIsForMaster } from "../src/lib/cluster";
import type { ClusterNode } from "../src/lib/types";

const node = (state: ClusterNode["state"]): ClusterNode => ({ id: state, name: state, role: "slave", agent: false, self: false, active: false, misses: [], state, address: "", ip: "", version: "", lastSeenAt: null, joinedAt: "", clockSkewSeconds: null, jobs: 0, networks: [] });

describe("the Cluster page's words", () => {
  it("counts the nodes that are online", () => {
    expect(onlineText([node("online"), node("offline"), node("version")])).toBe("1 of 3 nodes online");
    expect(onlineText([node("online")])).toBe("1 of 1 node online");
  });
  it("says how far a clock is off, and which way", () => {
    expect(skewText(45)).toBe("Its clock is 45 seconds ahead");
    expect(skewText(-300)).toBe("Its clock is 5 minutes behind");
    expect(skewText(10_800)).toBe("Its clock is 3 hours ahead");
  });
  it("names the nodes that poll a network", () => {
    const nodes = [{ ...node("online"), id: "m", name: "poller1", role: "master" as const, active: true }, { ...node("offline"), id: "e", name: "branch-east" }];
    expect(pollersText(["all"], nodes)).toBe("every node");
    expect(pollersText(["master", "e"], nodes)).toBe("poller1, branch-east");
    expect(pollersText([], nodes)).toBe("");
  });
  it("warns which networks nobody polls once a node is removed", () => {
    const east = { ...node("online"), name: "branch-east" };
    expect(removeQuestion({ ...east, networks: [{ id: 1, name: "HQ", only: false }] })).not.toContain("HQ");
    expect(removeQuestion({ ...east, networks: [{ id: 1, name: "HQ", only: false }, { id: 2, name: "East", only: true }] })).toContain("Only branch-east polls East: that network is not scanned until you choose another node on its form.");
    const many = [1, 2, 3, 4, 5].map((id) => ({ id, name: `N${id}`, only: true }));
    expect(removeQuestion({ ...east, networks: many })).toContain("polls N1, N2, N3, and 2 more: those networks are not scanned");
  });
  it("says what a node is doing", () => {
    expect([0, 1, 1200].map(jobsText)).toEqual(["Idle", "1 read under way", "1,200 reads under way"]);
  });
  it("does not say what a node that is gone is doing, nor that an HA master of another version copies", () => {
    const ha = { ...node("online"), role: "master" as const };
    expect([node("online"), node("offline"), ha, { ...ha, state: "version" as const }, { ...ha, state: "offline" as const }, node("away")].map(nowText)).toEqual(["Idle", "—", "Copies the master", "Waits for the same version", "—", "Works for the other master"]);
  });
  it("is connecting until the first call is answered or fails", () => {
    const master = { name: "poller1", address: "", reachable: false, lastContactAt: null, error: "", removed: false };
    expect([master, { ...master, error: "no answer" }, { ...master, reachable: true }, { ...master, removed: true }].map((each) => contactText(each).label)).toEqual(["Connecting", "Not connected", "Connected", "Removed"]);
  });
  it("says what the HA master polls after a takeover, when no slave does", () => {
    const first = { ...node("online"), role: "master" as const, active: true, networks: [{ id: 1, name: "HQ", only: true }, { id: 2, name: "East", only: false }] };
    expect(haNote([first], "poller2")).toBe("After a takeover, poller2 polls HQ. If it cannot reach that network from where it is, let a slave that can reach it poll it.");
    expect(haNote([{ ...first, networks: [] }], "poller2")).toBe("");
  });
  it("says whose accounts a node has", () => {
    expect(["standalone", "master", undefined].map(accountsText)).toEqual(["", "", ""]);
    expect(accountsText("slave")).toContain("accounts of its own");
    expect(accountsText("standby")).toContain("your account on the master");
  });
  it("says which machines a crypto scan comes from", () => {
    expect(cryptoFrom([])).toBe("from this NerdPoll host, at a fixed rate");
    expect(cryptoFrom(["branch-east"])).toBe("from branch-east, at a fixed rate");
    expect(cryptoFrom(["poller1", "branch-east", "branch-west"])).toBe("from poller1, branch-east and branch-west, which share one fixed rate");
  });
  it("gives a Docker command that holds the token", () => {
    const command = dockerSlave("npj_abc", "1.2.3");
    expect(command).toContain("-e NERDPOLL_JOIN=npj_abc \\\n");
    expect(command).toMatch(/nerdpoll1337:1\.2\.3$/);
  });
  it("tells the master from the HA master, which polls nothing", () => {
    const nodes = [{ ...node("online"), role: "master" as const, active: true }, { ...node("online"), role: "master" as const }, node("online")];
    expect(nodes.map(roleText)).toEqual(["Master", "HA master", "Slave"]);
    expect(nodes.map(polls)).toEqual([true, false, true]);
  });
  it("says how the HA master's copy stands", () => {
    const ha = { autoTakeover: true, standby: "poller2", behindSeconds: 0, problem: "", takeover: null, comparison: null };
    expect(copyText({ ...ha, copy: "in_step" }).label).toBe("In step");
    expect(copyText({ ...ha, copy: "behind", behindSeconds: 300 }).label).toBe("5 minutes behind");
    expect(copyText({ ...ha, copy: "offline", behindSeconds: 45 }).detail).toBe("The last change arrived 45 seconds ago.");
  });
  it("knows a token for the HA master, with the line breaks a terminal added", () => {
    const token = (payload: object) => `npj_${btoa(JSON.stringify(payload)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "")}`;
    const master = token({ v: 1, i: "a?b>c", r: "m" });
    expect(tokenIsForMaster(`${master.slice(0, 9)}\n  ${master.slice(9)}`)).toBe(true);
    expect([token({ v: 1 }), "npj_%%", "", "hello"].map(tokenIsForMaster)).toEqual([false, false, false, false]);
  });
  it("gives a Docker command for the HA master, with its address and its port open", () => {
    expect(dockerMaster("npj_abc", "1.2.3", " poller2.example.com:9000 ")).toContain("-p 9000:8791 \\\n");
    const command = dockerMaster("npj_abc", "1.2.3", "2001:db8::10");
    expect(command).toContain("-p 8791:8791 \\\n");
    expect(command).toContain("-e NERDPOLL_CLUSTER_ADDRESS=2001:db8::10 \\\n");
    expect(dockerMaster("npj_abc", "1.2.3", "")).toContain("NERDPOLL_CLUSTER_ADDRESS=ADDRESS-OF-THAT-MACHINE");
  });
  it("leaves a slave only the pages it has", () => {
    expect(["/cluster", "/users", "/tokens", "/audit", "/profile", "/docs/docs/users.md"].every(slaveHasPage)).toBe(true);
    expect(["/dashboard", "/networks", "/devices/3", "/settings", "/profiles"].some(slaveHasPage)).toBe(false);
  });
});
