// In NerdGram on a device page (#131): how the card says where a device sits, its power, what depends on it,
// and where NerdGram's record differs from what NerdPoll read.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NerdGramFactsCard, differs, impactCounts, placeText, powerText } from "../src/components/NerdGramFacts";
import type { Device } from "../src/lib/types";

describe("NerdGram facts on a device page (#131)", () => {
  it("says where a row sits, leaving out what the rack elevation does not record", () => {
    expect(placeText({ rack: "R12", position: "20", heightU: "2", face: "front" })).toBe("Rack R12 · U20 (2U) · front");
    expect(placeText({ rack: "R12", position: "20", heightU: "", face: "" })).toBe("Rack R12 · U20");
    expect(placeText({ rack: "", position: "", heightU: "1", face: "" })).toBe("No rack");
  });

  it("names each power feed, and says nothing for none", () => {
    expect(powerText({ power: [{ psu: 1, pdu: "PDU-A", outlet: "7" }, { psu: 2, pdu: "PDU-B", outlet: "" }] })).toBe("PSU 1 on PDU-A outlet 7 · PSU 2 on PDU-B");
    expect(powerText({ power: [{ psu: 2, pdu: "", outlet: "4" }] })).toBe("PSU 2 on no PDU outlet 4");
    expect(powerText({ power: [] })).toBe("");
  });

  it("counts what depends on a device, leaving out what is zero", () => {
    expect(impactCounts({ power: 0, powerDown: 0, devices: 1, circuits: 2, cabling: 1, addresses: 0, documents: 3 })).toEqual([
      { n: 1, label: "device loses a connection" },
      { n: 2, label: "circuits" },
      { n: 1, label: "cable" },
      { n: 3, label: "documents to check" },
    ]);
    expect(impactCounts({ power: 0, powerDown: 0, devices: 0, circuits: 0, cabling: 0, addresses: 0, documents: 0 })).toEqual([]);
  });

  it("flags a model or serial only when both sides know it and they differ", () => {
    expect(differs("LAB0000F001", "lab0000f001")).toBe(false);
    expect(differs("LAB0000F001", "LAB0000F002")).toBe(true);
    expect(differs("", "LAB0000F002")).toBe(false);
    expect(differs("LAB0000F001", " ")).toBe(false);
  });

  it("shows nothing when no connection draws the network, and asks nothing until someone looks the device up", () => {
    const device = { id: 7, name: "rk-core1.example.com", managementIp: "203.0.113.56" } as Device;
    expect(renderToStaticMarkup(createElement(NerdGramFactsCard, { device, connections: 0, isAdmin: true }))).toBe("");
    const one = renderToStaticMarkup(createElement(NerdGramFactsCard, { device, connections: 1, isAdmin: false }));
    expect(one).toContain("In NerdGram");
    expect(one).toContain("from the NerdGram connection that draws its network.");
    expect(one).toContain("Links into NerdGram are for administrators.");
    expect(one).toContain("Look up in NerdGram");
    expect(one).not.toContain("ng-rack");
    const two = renderToStaticMarkup(createElement(NerdGramFactsCard, { device, connections: 2, isAdmin: true }));
    expect(two).toContain("from the 2 NerdGram connections that draw its network.");
    expect(two).not.toContain("for administrators");
  });
});
