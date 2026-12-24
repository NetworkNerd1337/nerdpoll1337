import { describe, expect, it } from "vitest";
import { cryptoFrom, dockerSlave, jobsText, onlineText, pollersText, removeQuestion, skewText, slaveHasPage } from "../src/lib/cluster";
import type { ClusterNode } from "../src/lib/types";

const node = (state: ClusterNode["state"]): ClusterNode => ({ id: state, name: state, role: "slave", self: false, state, address: "", ip: "", version: "", lastSeenAt: null, joinedAt: "", clockSkewSeconds: null, jobs: 0, networks: [] });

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
    const nodes = [{ ...node("online"), id: "m", name: "poller1", self: true }, { ...node("offline"), id: "e", name: "branch-east" }];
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
  it("leaves a slave only the pages it has", () => {
    expect(["/cluster", "/users", "/tokens", "/audit", "/profile"].every(slaveHasPage)).toBe(true);
    expect(["/dashboard", "/networks", "/devices/3", "/settings", "/profiles"].some(slaveHasPage)).toBe(false);
  });
});
