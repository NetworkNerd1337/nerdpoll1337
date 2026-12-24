// The lab's gNMI devices (#155): fake gNMI servers on 127.0.0.1 (fakeGnmi.ts) that answer for documentation
// addresses through redirectGnmiFactory, so nothing dials a real device. Their CA is made when the lab starts and is
// served at GET /lab/gnmi/ca on the lab's fake NerdGram, for a browser test to paste into a credential. GET
// /lab/gnmi/other-ca gives a CA that signed nothing here, for the test of a certificate that does not verify.
//
//   198.51.100.231:9339   TLS, certificate for gnmi1.example.com and 198.51.100.231, user name and password. An Arista
//                         switch in OpenConfig (#156): a trunk, an access port, a LAG, a VRF, BGP, hardware, and an
//                         LLDP neighbor on Ethernet1, br-rtr1.example.com (198.51.100.1, an SNMP router in the lab).
//   198.51.100.232:57400  plain text, user name and password (a lab-only setup: a real device should use TLS)
import { redirectGnmiFactory, type GnmiClientFactory } from "../src/discovery/gnmi.js";
import { makeCertificate } from "./certs.js";
import { startFakeGnmi, type FakeGnmi, type FakeGnmiDevice } from "./fakeGnmi.js";
import { ARISTA_LEAF, type OpenConfigDevice } from "./openconfigFixtures.js";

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

function gnmi1(): OpenConfigDevice {
  let text = JSON.stringify(ARISTA_LEAF.paths);
  for (const [from, to] of GNMI1_RENAMES) {
    if (!text.includes(from)) throw new Error(`The lab's gnmi1 rename ${from} matched nothing in the fixture.`);
    text = text.split(from).join(to);
  }
  return { ...ARISTA_LEAF, paths: JSON.parse(text) as Record<string, unknown> };
}

export const LAB_GNMI_USER = "lab-gnmi";
export const LAB_GNMI_PASSWORD = "placeholder-lab-gnmi";
export const LAB_GNMI_TLS = "198.51.100.231";
export const LAB_GNMI_PLAIN = "198.51.100.232";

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
  const tls = await startFakeGnmi({ ...gnmi1(), username: LAB_GNMI_USER, password: LAB_GNMI_PASSWORD }, { leaf });
  const plain = await startFakeGnmi(device("gnmi2"), "plaintext");
  return {
    factory: redirectGnmiFactory({ [LAB_GNMI_TLS]: { 9339: tls.port }, [LAB_GNMI_PLAIN]: { 57400: plain.port } }),
    ca: ca.cert,
    otherCa: otherCa.cert,
    servers: [tls, plain],
    close: async () => {
      await Promise.all([tls.close(), plain.close()]);
    },
  };
}
