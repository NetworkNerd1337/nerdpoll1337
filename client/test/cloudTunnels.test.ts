// VPNs checked from both ends (#136): how a cloud tunnel's match reads in the Cloud tunnels view.
import { describe, expect, it } from "vitest";
import { tunnelMatch } from "../src/components/CloudTunnels";
import type { CloudTunnel } from "../src/lib/types";

const tunnel = (fields: Partial<CloudTunnel>): CloudTunnel => ({
  device: { id: 7, name: "core-tgw", provider: "aws" },
  networkId: 2,
  networkName: "AWS",
  interface: "vpn-0a1b2c3d4e5f60001 tunnel 1",
  peerAddress: "203.0.113.46",
  peerName: "hq-wan-rtr1",
  state: "UP",
  policy: { versions: ["IKEv2"], encryption: ["AES-GCM-16-256"], integrity: ["SHA2-384"], groups: ["ECP-384 (20)"], addke: [], source: "configured" },
  status: "matched",
  gateway: {
    endpointId: 40,
    address: "203.0.113.46",
    port: 500,
    networkId: 3,
    networkName: "WAN edge",
    versions: ["IKEv2"],
    complete: true,
    lastSeenAt: "2026-12-01T00:00:00.000Z",
  },
  peerDevice: { id: 9, name: "wan-rtr1" },
  common: { version: "IKEv2", encryption: ["AES-GCM-16-256"], integrity: ["SHA2-384"], groups: ["ECP-384 (20)"] },
  postQuantum: { cloud: true, gateway: true },
  findings: [],
  ...fields,
});

const finding = (rule: string, severity: "high" | "medium" | "low", title: string) => ({ rule, severity, title, detail: "" });

describe("Cloud tunnels (#136)", () => {
  it("says why nothing is compared when the gateway was not scanned or did not answer", () => {
    expect(tunnelMatch(tunnel({ status: "not_scanned", gateway: null, common: null }))).toEqual({ kind: "warn", label: "Gateway not scanned", severity: null });
    expect(tunnelMatch(tunnel({ status: "silent", common: null }))).toEqual({ kind: "warn", label: "No IKE answer", severity: null });
  });

  it("calls a tunnel with no finding a strong match", () => {
    expect(tunnelMatch(tunnel({}))).toEqual({ kind: "ok", label: "Strong match", severity: null });
  });

  it("gives the worst severity and names the serious findings, leaving out the post-quantum one", () => {
    const match = tunnelMatch(
      tunnel({
        findings: [
          finding("vpn-gateway-weaker", "medium", "VPN: gateway takes weaker than the cloud needs"),
          finding("vpn-version-mismatch", "high", "VPN: no common IKE version"),
          finding("vpn-no-pq", "low", "VPN: no ML-KEM in common"),
        ],
      }),
    );
    expect(match).toEqual({ kind: "finding", severity: "high", label: "no common IKE version · gateway takes weaker than the cloud needs" });
  });

  it("says classical key exchange only when that is the tunnel's one finding", () => {
    expect(tunnelMatch(tunnel({ findings: [finding("vpn-no-pq", "low", "VPN: no ML-KEM in common")] }))).toEqual({
      kind: "finding",
      severity: "low",
      label: "Classical key exchange only",
    });
  });
});
