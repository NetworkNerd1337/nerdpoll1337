// The lab's gNMI devices (#155): fake gNMI servers on 127.0.0.1 (fakeGnmi.ts) that answer for documentation
// addresses through redirectGnmiFactory, so nothing dials a real device. Their CA is made when the lab starts and is
// served at GET /lab/gnmi/ca on the lab's fake NerdGram, for a browser test to paste into a credential. GET
// /lab/gnmi/other-ca gives a CA that signed nothing here, for the test of a certificate that does not verify.
//
//   198.51.100.231:9339   TLS, certificate for gnmi1.example.com and 198.51.100.231, user name and password. An Arista
//                         switch in OpenConfig (#156): a trunk, an access port, a LAG, a VRF, BGP, hardware, and an
//                         LLDP neighbor on Ethernet1, br-rtr1.example.com (198.51.100.1, an SNMP router in the lab).
//   198.51.100.232:57400  plain text, user name and password (a lab-only setup: a real device should use TLS)
//   198.51.100.233:57400  TLS, certificate for leaf2.example.com and 198.51.100.233 from the same CA. A Nokia SR Linux
//                         leaf (#157) that answers SNMP too (lab.ts), so the network's gNMI mode decides which reads
//                         it; its LLDP neighbor on ethernet-1/1 is br-sw1.example.com (198.51.100.2).
//   203.0.113.87:9339     TLS, certificate for sd-gn1.example.com and 203.0.113.87 from the same CA. An Arista switch
//                         with hosts, a VRRP group, and an IS-IS neighbor (#304).
import { redirectGnmiFactory, type GnmiClientFactory } from "../src/discovery/gnmi.js";
import { makeCertificate } from "./certs.js";
import { startFakeGnmi, type FakeGnmi, type FakeGnmiDevice } from "./fakeGnmi.js";
import { ARISTA_DEPTH, ARISTA_LEAF, NOKIA_SRL, type OpenConfigDevice } from "./openconfigFixtures.js";

/**
 * gnmi1's OpenConfig: the test fixture's Arista switch, renamed and readdressed into the lab's own ranges so that
 * nothing in it overlaps the HQ network, and its LLDP neighbor is br-rtr1. Each pair is a whole quoted JSON value.
 */
const GNMI1_RENAMES: [string, string][] = [
  ['"leaf1"', '"gnmi1"'],
  ['"spine1.example.com"', '"br-rtr1.example.com"'],
  ['"192.0.2.1"', '"198.51.100.1"'],
  ['"port-id":"Ethernet1"', '"port-id":"ge-0/0/2"'],
  ['"to spine1"', '"to br-rtr1"'],
  ['"Arista Networks EOS version 4.32.1F running on an Arista DCS-7280"', '"Juniper Networks, Inc. mx204 internet router"'],
  ['"192.0.2.130"', '"198.51.100.237"'],
  ['"192.0.2.131"', '"198.51.100.238"'],
  ['"192.0.2.31"', '"198.51.100.239"'],
  ['"198.51.100.31"', '"198.51.100.231"'],
  ['"2001:DB8::31"', '"2001:DB8::231"'],
  ['"LAB0000A031"', '"LAB0000G231"'],
  ['"LAB0000P031"', '"LAB0000Q231"'],
];

/** leaf2's OpenConfig: the Nokia SR Linux fixture, given a domain, readdressed, and with br-sw1 as its LLDP neighbor. */
const LEAF2_RENAMES: [string, string][] = [
  ['"openconfig-system:hostname":"leaf2"', '"openconfig-system:hostname":"leaf2","openconfig-system:domain-name":"example.com"'],
  ['"spine1.example.com"', '"br-sw1.example.com"'],
  ['"port-id":"Ethernet2"', '"port-id":"ge-0/0/46"'],
  ['"192.0.2.1"', '"198.51.100.2"'],
  ['"to spine1"', '"to br-sw1"'],
  ['"198.51.100.34"', '"198.51.100.233"'],
  ['"LAB0000N034"', '"LAB0000N233"'],
];

/** A fixture with each rename applied to its paths; a rename that matches nothing is a mistake in the lab. */
function renamed(fixture: OpenConfigDevice, renames: [string, string][], name: string): OpenConfigDevice {
  let text = JSON.stringify(fixture.paths);
  for (const [from, to] of renames) {
    if (!text.includes(from)) throw new Error(`The lab's ${name} rename ${from} matched nothing in the fixture.`);
    text = text.split(from).join(to);
  }
  return { ...fixture, paths: JSON.parse(text) as Record<string, unknown> };
}

export const LAB_GNMI_USER = "lab-gnmi";
export const LAB_GNMI_PASSWORD = "placeholder-lab-gnmi";
export const LAB_GNMI_TLS = "198.51.100.231";
export const LAB_GNMI_PLAIN = "198.51.100.232";
export const LAB_GNMI_DUAL = "198.51.100.233";
export const LAB_GNMI_DEPTH = "203.0.113.87";

export type GnmiLab = { factory: GnmiClientFactory; ca: string; otherCa: string; servers: FakeGnmi[]; close(): Promise<void> };

export async function startGnmiLab(): Promise<GnmiLab> {
  const ca = makeCertificate({ commonName: "NerdPoll Lab gNMI CA", organization: "Example", isCa: true, key: { type: "ec", curve: "P-256" } });
  const otherCa = makeCertificate({ commonName: "Some Other CA", organization: "Example", isCa: true, key: { type: "ec", curve: "P-256" } });
  const leaf = makeCertificate({ commonName: "gnmi1.example.com", dnsNames: ["gnmi1.example.com"], ipAddresses: [LAB_GNMI_TLS], issuer: ca });
  const device = (hostname: string): FakeGnmiDevice => ({
    username: LAB_GNMI_USER,
    password: LAB_GNMI_PASSWORD,
    paths: { "/system/state": { "openconfig-system:hostname": hostname } },
  });
  const leaf2 = makeCertificate({ commonName: "leaf2.example.com", dnsNames: ["leaf2.example.com"], ipAddresses: [LAB_GNMI_DUAL], issuer: ca });
  const depthLeaf = makeCertificate({ commonName: "sd-gn1.example.com", dnsNames: ["sd-gn1.example.com"], ipAddresses: [LAB_GNMI_DEPTH], issuer: ca });
  const sign = { username: LAB_GNMI_USER, password: LAB_GNMI_PASSWORD };
  const tls = await startFakeGnmi({ ...renamed(ARISTA_LEAF, GNMI1_RENAMES, "gnmi1"), ...sign }, { leaf });
  const plain = await startFakeGnmi(device("gnmi2"), "plaintext");
  const dual = await startFakeGnmi({ ...renamed(NOKIA_SRL, LEAF2_RENAMES, "leaf2"), ...sign }, { leaf: leaf2 });
  const depth = await startFakeGnmi({ ...ARISTA_DEPTH, ...sign }, { leaf: depthLeaf });
  const servers = [tls, plain, dual, depth];
  return {
    factory: redirectGnmiFactory({ [LAB_GNMI_TLS]: { 9339: tls.port }, [LAB_GNMI_PLAIN]: { 57400: plain.port }, [LAB_GNMI_DUAL]: { 57400: dual.port }, [LAB_GNMI_DEPTH]: { 9339: depth.port } }),
    ca: ca.cert,
    otherCa: otherCa.cert,
    servers,
    close: async () => {
      await Promise.all(servers.map((server) => server.close()));
    },
  };
}
