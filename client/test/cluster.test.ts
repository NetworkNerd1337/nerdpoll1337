import { describe, expect, it } from "vitest";
import { dockerSlave, onlineText, skewText, slaveHasPage } from "../src/lib/cluster";
import type { ClusterNode } from "../src/lib/types";

const node = (state: ClusterNode["state"]): ClusterNode => ({ id: state, name: state, role: "slave", self: false, state, address: "", ip: "", version: "", lastSeenAt: null, joinedAt: "", clockSkewSeconds: null });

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
