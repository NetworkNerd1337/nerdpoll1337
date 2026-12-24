// The lab's gNMI devices (#155): fake gNMI servers on 127.0.0.1 (fakeGnmi.ts) that answer for documentation
// addresses through redirectGnmiFactory, so nothing dials a real device. Their CA is made when the lab starts and is
// served at GET /lab/gnmi/ca on the lab's fake NerdGram, for a browser test to paste into a credential. GET
// /lab/gnmi/other-ca gives a CA that signed nothing here, for the test of a certificate that does not verify.
//
//   198.51.100.231:9339   TLS, certificate for gnmi1.example.com and 198.51.100.231, user name and password
//   198.51.100.232:57400  plain text, user name and password (a lab-only setup: a real device should use TLS)
import { redirectGnmiFactory, type GnmiClientFactory } from "../src/discovery/gnmi.js";
import { makeCertificate } from "./certs.js";
import { startFakeGnmi, type FakeGnmi, type FakeGnmiDevice } from "./fakeGnmi.js";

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
  const tls = await startFakeGnmi(device("gnmi1"), { leaf });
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
