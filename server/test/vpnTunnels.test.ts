// VPNs checked from both ends (#136): the cloud side of each IPsec tunnel,
// read from the fake AWS, Azure, and GCP accounts, against what a crypto scan
// with UDP on read from the gateway at the tunnel's peer address. The lab
// gateway at 203.0.113.46 (the fake AWS VPN's customer gateway) answers IKEv1
// only, on 127.0.0.1 behind the crypto probe's seam.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AWS_IKE_DEFAULTS, AZURE_IKE_DEFAULTS, awsIkePolicy, azureIkePolicy, GCP_IKEV1_DEFAULTS, GCP_IKEV2_DEFAULTS, gcpIkePolicy } from "../src/cloud/ikePolicy.js";
import { safeVpnConnection } from "../src/cloud/aws/sdk.js";
import type { CloudIkePolicy } from "../src/cloud/model.js";
import { compareTunnel, gatewayOffer, integrityName, type GatewayOffer } from "../src/crypto/vpn.js";
import type { IkeFound } from "../src/crypto/ike.js";
import { startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { fakeAwsFactory, LAB_AWS_ACCESS_KEY_ID, LAB_AWS_PSK, LAB_AWS_SECRET, labAwsAccount } from "./fakeAws.js";
import { adminAgent, makeTestApp, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let lab: CryptoLab | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await lab?.close();
  lab = undefined;
});

const policy = (fields: Partial<CloudIkePolicy>): CloudIkePolicy => ({ ...AWS_IKE_DEFAULTS, source: "configured", ...fields });
const offer = (fields: Partial<GatewayOffer>): GatewayOffer => ({ versions: ["IKEv2"], byVersion: {}, complete: true, postQuantum: false, ...fields });

describe("the cloud side's IKE settings", () => {
  it("reads an AWS tunnel's phase 1 lists in NerdPoll's names, and AWS's defaults for each list it leaves empty", () => {
    expect(
      awsIkePolicy({
        IkeVersions: [{ Value: "ikev2" }],
        Phase1EncryptionAlgorithms: [{ Value: "AES256-GCM-16" }, { Value: "AES128" }],
        Phase1IntegrityAlgorithms: [{ Value: "SHA2-384" }],
        Phase1DHGroupNumbers: [{ Value: 20 }, { Value: 35 }],
        Phase1AdditionalKeyExchanges: [{ KeyExchangeMethods: [{ Value: 36 }] }],
      }),
    ).toEqual({ versions: ["IKEv2"], encryption: ["AES-GCM-16-256", "AES-CBC-128"], integrity: ["SHA2-384"], groups: [20, 35], addke: [36], source: "configured" });
    expect(awsIkePolicy(undefined)).toEqual(AWS_IKE_DEFAULTS);
    expect(awsIkePolicy({ IkeVersions: [{ Value: "ikev1" }] })).toEqual({ ...AWS_IKE_DEFAULTS, versions: ["IKEv1"], source: "configured" });
  });

  it("copies only the IKE fields from an AWS VPN connection: the pre-shared key and the customer gateway configuration stay behind", () => {
    const safe = safeVpnConnection({
      VpnConnectionId: "vpn-0a1b2c3d4e5f60001",
      CustomerGatewayConfiguration: `<pre_shared_key>${LAB_AWS_PSK}</pre_shared_key>`,
      Options: {
        TunnelOptions: [
          {
            OutsideIpAddress: "203.0.113.100",
            PreSharedKey: LAB_AWS_PSK,
            IkeVersions: [{ Value: "ikev2" }],
            Phase1EncryptionAlgorithms: [{ Value: "AES256-GCM-16" }],
            Phase1IntegrityAlgorithms: [{ Value: "SHA2-384" }],
            Phase1DHGroupNumbers: [{ Value: 20 }],
          },
        ],
      },
    } as never);
    expect(JSON.stringify(safe)).not.toContain(LAB_AWS_PSK);
    expect(safe.Options?.TunnelOptions?.[0]).toMatchObject({ IkeVersions: [{ Value: "ikev2" }], Phase1DHGroupNumbers: [{ Value: 20 }] });
    expect(awsIkePolicy(safe.Options?.TunnelOptions?.[0])).toMatchObject({ encryption: ["AES-GCM-16-256"], integrity: ["SHA2-384"], groups: [20] });
  });

  it("reads an Azure connection's protocol and custom policy, and Azure's defaults without one", () => {
    expect(azureIkePolicy("IKEv2", [{ ikeEncryption: "GCMAES256", ikeIntegrity: "SHA384", dhGroup: "ECP384", ipsecEncryption: "GCMAES256", pfsGroup: "ECP384" }])).toEqual({
      versions: ["IKEv2"],
      encryption: ["AES-GCM-16-256"],
      integrity: ["SHA2-384"],
      groups: [20],
      addke: [],
      source: "configured",
    });
    expect(azureIkePolicy("IKEv1", [{ ikeEncryption: "DES3", ikeIntegrity: "SHA1", dhGroup: "DHGroup2" }])).toMatchObject({ versions: ["IKEv1"], encryption: ["3DES"], integrity: ["SHA1"], groups: [2] });
    expect(azureIkePolicy(undefined, [])).toEqual({ versions: ["IKEv2"], ...AZURE_IKE_DEFAULTS });
  });

  it("uses Google's documented ciphers for a GCP tunnel's IKE version", () => {
    expect(gcpIkePolicy(2)).toEqual(GCP_IKEV2_DEFAULTS);
    expect(gcpIkePolicy("1")).toEqual(GCP_IKEV1_DEFAULTS);
  });

  it("documents each provider's defaults in docs/cloud.md as the code has them", () => {
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "docs", "cloud.md"), "utf8");
    const section = doc.slice(doc.indexOf("### IKE settings of VPN tunnels"));
    for (const [name, defaults] of [
      ["AWS", AWS_IKE_DEFAULTS],
      ["Azure", AZURE_IKE_DEFAULTS],
      ["GCP IKEv2", GCP_IKEV2_DEFAULTS],
      ["GCP IKEv1", GCP_IKEV1_DEFAULTS],
    ] as const) {
      const row = section.split("\n").find((line) => line.startsWith(`| ${name} |`));
      expect(row, name).toBeTruthy();
      expect(row).toContain(defaults.encryption.join(", "));
      expect(row).toContain(defaults.integrity.join(", "));
      expect(row).toContain(defaults.groups.join(", "));
    }
  });
});

describe("matching a tunnel to its gateway", () => {
  it("names integrity and PRF transforms by their hash", () => {
    expect(["HMAC-SHA2-256-128", "HMAC-SHA2-256", "HMAC-SHA1-96", "SHA1", "HMAC-MD5", "AES-XCBC-96"].map(integrityName)).toEqual(["SHA2-256", "SHA2-256", "SHA1", "SHA1", "MD5", ""]);
  });

  it("reads what a gateway takes from its IKE inventory, by version", () => {
    const ike: IkeFound = {
      versions: ["IKEv2", "IKEv1"],
      natT: false,
      chosen: { encr: "AES-GCM-16-256", prf: "HMAC-SHA2-384", integ: "NONE", ke: "ECP-384 (20)", addke: [] },
      accepted: { encr: ["AES-GCM-16-256", "AES-CBC-128"], prf: ["HMAC-SHA2-384", "HMAC-SHA1"], integ: ["HMAC-SHA1-96"], ke: ["ECP-384 (20)", "MODP-2048 (14)"], addke: [] },
      enumerated: true,
      incomplete: false,
      v1: { chosen: { encr: "AES-CBC-128", hash: "SHA1", auth: "pre-shared key", group: "MODP-1024 (2)" }, weak: { encr: "3DES", hash: "SHA1", auth: "pre-shared key", group: "MODP-1024 (2)" } },
      postQuantum: false,
      notes: [],
    };
    expect(gatewayOffer(ike)).toEqual({
      versions: ["IKEv2", "IKEv1"],
      byVersion: {
        IKEv2: { encryption: ["AES-GCM-16-256", "AES-CBC-128"], integrity: ["SHA2-384", "SHA1"], groups: [20, 14] },
        IKEv1: { encryption: ["AES-CBC-128", "3DES"], integrity: ["SHA1"], groups: [2] },
      },
      complete: true,
      postQuantum: false,
    });
    expect(gatewayOffer({ ...ike, enumerated: false }).complete).toBe(false);
  });

  it("finds no common IKE version", () => {
    const { common, findings } = compareTunnel(policy({ versions: ["IKEv2"] }), offer({ versions: ["IKEv1"], byVersion: { IKEv1: { encryption: ["AES-CBC-128"], integrity: ["SHA1"], groups: [2] } } }));
    expect(common).toBeNull();
    expect(findings.map((finding) => finding.rule)).toEqual(["vpn-version-mismatch", "vpn-gateway-weaker", "vpn-no-pq"]);
    expect(findings[0]!.detail).toBe("the cloud allows IKEv2; the gateway answered IKEv1");
    expect(findings[1]!.detail).toBe("the gateway also takes IKEv1; the cloud asks for none of them");
  });

  it("finds no common proposal, naming what is missing, only when the gateway's lists are whole", () => {
    const cloud = policy({ versions: ["IKEv2"], encryption: ["AES-GCM-16-256"], integrity: ["SHA2-384"], groups: [20] });
    const gateway = offer({ byVersion: { IKEv2: { encryption: ["AES-CBC-256"], integrity: ["SHA2-256"], groups: [20] } } });
    const { common, findings } = compareTunnel(cloud, gateway);
    expect(common).toBeNull();
    expect(findings.find((finding) => finding.rule === "vpn-no-common")?.detail).toBe(
      "IKEv2: no common encryption (cloud AES-GCM-16-256; gateway AES-CBC-256); no common integrity (cloud SHA2-384; gateway SHA2-256)",
    );
    expect(compareTunnel(cloud, { ...gateway, complete: false }).findings.map((finding) => finding.rule)).toEqual(["vpn-no-pq"]);
  });

  it("finds a weak proposal in common, and weak transforms the gateway takes that the cloud does not ask for", () => {
    const { common, findings } = compareTunnel(
      AWS_IKE_DEFAULTS,
      offer({ versions: ["IKEv1"], byVersion: { IKEv1: { encryption: ["AES-CBC-128", "3DES"], integrity: ["SHA1"], groups: [2] } } }),
    );
    expect(common).toEqual({ version: "IKEv1", encryption: ["AES-CBC-128"], integrity: ["SHA1"], groups: [2] });
    expect(Object.fromEntries(findings.map((finding) => [finding.rule, finding.detail]))).toEqual({
      "vpn-weak-common": "IKEv1, IKEv1 SHA1, IKEv1 MODP-1024 (2)",
      "vpn-gateway-weaker": "the gateway also takes IKEv1 3DES; the cloud asks for none of them",
      "vpn-no-pq": "neither side offers ML-KEM",
    });
  });

  it("finds nothing but a strong common proposal when both sides agree, and post-quantum when both offer ML-KEM", () => {
    const cloud = policy({ versions: ["IKEv2"], encryption: ["AES-GCM-16-256"], integrity: ["SHA2-384"], groups: [20], addke: [36] });
    const gateway = offer({ byVersion: { IKEv2: { encryption: ["AES-GCM-16-256", "AES-GCM-16-128"], integrity: ["SHA2-384", "SHA2-512"], groups: [20, 31] } }, postQuantum: true });
    expect(compareTunnel(cloud, gateway)).toEqual({ common: { version: "IKEv2", encryption: ["AES-GCM-16-256"], integrity: ["SHA2-384"], groups: [20] }, findings: [] });
    expect(compareTunnel(cloud, { ...gateway, postQuantum: false }).findings).toEqual([{ rule: "vpn-no-pq", detail: "the cloud offers ML-KEM; the gateway does not" }]);
  });
});

describe("cloud tunnels against a scanned gateway", () => {
  async function setup() {
    lab = await startCryptoLab();
    test = await makeTestApp({ cryptoProbe: lab.probe, awsApi: fakeAwsFactory([labAwsAccount()]) });
    const admin = await adminAgent(test);
    expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 8, cryptoTimeoutMs: 1500 })).status).toBe(200);
    const aws = await admin.post("/api/credentials").send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
    expect(aws.status, JSON.stringify(aws.body)).toBe(201);
    const cloud = await admin.post("/api/networks").send({ name: "AWS", kind: "aws", cloudCredentialId: aws.body.credential.id, cloudScope: "us-east-1" });
    expect(cloud.status, JSON.stringify(cloud.body)).toBe(201);
    await admin.post(`/api/networks/${cloud.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    return { admin, cloudId: cloud.body.network.id as number };
  }

  it("stores each tunnel's settings without its key, lists unscanned gateways, then matches the gateway once a crypto scan reads it", async () => {
    const { admin, cloudId } = await setup();
    // The key AWS returns with the tunnels is stored nowhere.
    const dump = test!.ctx.db.all<{ ike: string; remote_platform: string }>("SELECT ike, remote_platform FROM declared_links");
    expect(JSON.stringify(dump)).not.toContain(LAB_AWS_PSK);

    const { agent: viewer } = await userAgent(test!, admin);
    let list = (await viewer.get("/api/crypto/tunnels")).body;
    expect(list.counts).toEqual({ all: 2, matched: 0, notScanned: 2, silent: 0, findings: 0 });
    const [one, two] = list.items;
    expect(one).toMatchObject({
      interface: "vpn-0a1b2c3d4e5f60001 tunnel 1",
      peerAddress: "203.0.113.46",
      status: "not_scanned",
      gateway: null,
      policy: { versions: ["IKEv2"], encryption: ["AES-GCM-16-256"], integrity: ["SHA2-384"], groups: ["ECP-384 (20)"], addke: [], source: "configured" },
      device: { name: "core-tgw", provider: "aws" },
      networkId: cloudId,
    });
    expect(two.policy).toEqual({ ...AWS_IKE_DEFAULTS, groups: ["MODP-1024 (2)", ...[14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24].map((id) => expect.stringContaining(`(${id})`))] });
    // No findings until the gateway is scanned.
    expect((await viewer.get(`/api/crypto/findings?networkId=${cloudId}`)).body.items).toEqual([]);

    // A crypto scan with UDP of the customer gateway's address.
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const edge = await admin.post("/api/networks").send({ name: "WAN edge", targets: "203.0.113.46", snmpCredentialIds: [snmp.body.credential.id], cryptoAllowed: true, cryptoUdp: true });
    expect(edge.status, JSON.stringify(edge.body)).toBe(201);
    const edgeId = edge.body.network.id as number;
    expect((await admin.post(`/api/networks/${edgeId}/crypto-scan`).send({ scope: "all" })).status).toBe(202);
    await test!.ctx.cryptoScans.idle();

    list = (await viewer.get("/api/crypto/tunnels")).body;
    expect(list.counts).toEqual({ all: 2, matched: 2, notScanned: 0, silent: 0, findings: 2 });
    const configured = list.items[0];
    expect(configured).toMatchObject({ status: "matched", gateway: { address: "203.0.113.46", port: 500, networkId: edgeId, networkName: "WAN edge", versions: ["IKEv1"], complete: true }, common: null });
    expect(configured.findings.map((finding: { rule: string }) => finding.rule)).toEqual(["vpn-version-mismatch", "vpn-gateway-weaker", "vpn-no-pq"]);
    const defaults = list.items[1];
    expect(defaults.common).toEqual({ version: "IKEv1", encryption: ["AES-CBC-128"], integrity: ["SHA1"], groups: ["MODP-1024 (2)"] });
    expect(defaults.findings[0]).toEqual({ rule: "vpn-weak-common", severity: "high", title: "VPN: weak proposal in common", detail: "IKEv1, IKEv1 SHA1, IKEv1 MODP-1024 (2)" });
    expect(defaults.findings.map((finding: { rule: string }) => finding.rule)).toEqual(["vpn-weak-common", "vpn-gateway-weaker", "vpn-no-pq"]);

    // Filters: by status, by the gateway's network, by the cloud gateway, and by text.
    expect((await viewer.get("/api/crypto/tunnels?status=not_scanned")).body.total).toBe(0);
    expect((await viewer.get("/api/crypto/tunnels?status=findings")).body.total).toBe(2);
    expect((await viewer.get(`/api/crypto/tunnels?networkId=${edgeId}`)).body.total).toBe(2);
    expect((await viewer.get(`/api/crypto/tunnels?deviceId=${configured.device.id}`)).body.total).toBe(2);
    expect((await viewer.get("/api/crypto/tunnels?q=tunnel%202")).body.items.map((item: { interface: string }) => item.interface)).toEqual(["vpn-0a1b2c3d4e5f60001 tunnel 2"]);
    expect((await viewer.get("/api/crypto/tunnels?status=bogus")).status).toBe(400);
    expect((await viewer.get("/api/crypto/tunnels?other=1")).status).toBe(400);

    // The findings, in Crypto findings and its CSV, about the cloud gateway's tunnel.
    const findings = (await viewer.get(`/api/crypto/findings?networkId=${cloudId}`)).body;
    const mismatch = findings.items.find((item: { rule: string }) => item.rule === "vpn-version-mismatch");
    expect(mismatch).toMatchObject({
      severity: "high",
      title: "VPN: no common IKE version",
      label: "core-tgw vpn-0a1b2c3d4e5f60001 tunnel 1 to 203.0.113.46",
      detail: "the cloud allows IKEv2; the gateway answered IKEv1",
      target: { kind: "tunnel", interface: "vpn-0a1b2c3d4e5f60001 tunnel 1", peerAddress: "203.0.113.46" },
      device: { name: "core-tgw" },
    });
    expect(findings.byRule).toMatchObject({ "vpn-version-mismatch": 1, "vpn-weak-common": 1, "vpn-gateway-weaker": 2, "vpn-no-pq": 2 });
    expect((await viewer.get(`/api/crypto/findings?networkId=${edgeId}&rule=vpn-weak-common`)).body.total).toBe(1);
    const csv = (await viewer.get(`/api/crypto/findings.csv?networkId=${cloudId}&rule=vpn-weak-common`)).text;
    expect(csv).toContain("high,vpn-weak-common,VPN: weak proposal in common,core-tgw vpn-0a1b2c3d4e5f60001 tunnel 2 to 203.0.113.46,\"IKEv1, IKEv1 SHA1, IKEv1 MODP-1024 (2)\"");

    // The CBOM of the gateway's network has the cloud side of each tunnel, with how it matches.
    const cbom = (await viewer.get(`/api/crypto/cbom?networkIds=${edgeId}`)).body;
    const tunnel = cbom.components.find((component: { name: string }) => component.name === "IKE at core-tgw vpn-0a1b2c3d4e5f60001 tunnel 2 (cloud side)");
    expect(tunnel.cryptoProperties.protocolProperties).toMatchObject({ type: "ike", version: "2" });
    const props = Object.fromEntries(tunnel.properties.map((property: { name: string; value: string }) => [property.name, property.value]));
    expect(props).toMatchObject({
      "nerdpoll:provider": "aws",
      "nerdpoll:peerAddress": "203.0.113.46",
      "nerdpoll:policy": "provider defaults",
      "nerdpoll:gatewayEndpoint": "203.0.113.46:500/udp",
      "nerdpoll:match": "common proposal",
      "nerdpoll:commonProposal": "IKEv1: AES-CBC-128, SHA1, MODP-1024 (2)",
    });
    expect(props["nerdpoll:findings"]).toContain("vpn-weak-common: IKEv1, IKEv1 SHA1, IKEv1 MODP-1024 (2)");
    expect(JSON.stringify(cbom)).not.toContain(LAB_AWS_PSK);

    // The polled router at the peer address: found by an interface's exact address (its management
    // address is another; 203.0.113.146 does not count), as hybrid links find it, and its device
    // filter lists its tunnels. A device the gateway's own endpoint names would come first.
    expect(configured.peerDevice).toBeNull();
    const db = test!.ctx.db;
    const at = new Date().toISOString();
    db.run("INSERT INTO devices (id, network_id, management_ip, sys_name, first_seen_at, last_seen_at, last_polled_at) VALUES (901, ?, '198.51.100.65', 'wan-rtr1.example.com', ?, ?, ?)", [edgeId, at, at, at]);
    db.run(`INSERT INTO interfaces (device_id, if_index, name, ipv4) VALUES (901, 1, 'GigabitEthernet0/0/1', '[{"address":"203.0.113.46","prefixLength":30}]')`);
    db.run(`INSERT INTO interfaces (device_id, if_index, name, ipv4) VALUES (901, 2, 'GigabitEthernet0/0/2', '[{"address":"203.0.113.146","prefixLength":30}]')`);
    list = (await viewer.get("/api/crypto/tunnels?deviceId=901")).body;
    expect(list.total).toBe(2);
    expect(list.items.map((item: { peerDevice: unknown }) => item.peerDevice)).toEqual([
      { id: 901, name: "wan-rtr1.example.com" },
      { id: 901, name: "wan-rtr1.example.com" },
    ]);
    // A second polled device with the same address on an interface: neither is named.
    db.run("INSERT INTO devices (id, network_id, management_ip, sys_name, first_seen_at, last_seen_at, last_polled_at) VALUES (902, ?, '198.51.100.66', 'wan-rtr9.example.com', ?, ?, ?)", [edgeId, at, at, at]);
    db.run(`INSERT INTO interfaces (device_id, if_index, name, ipv4) VALUES (902, 1, 'GigabitEthernet0/0/1', '[{"address":"203.0.113.46","prefixLength":30}]')`);
    expect((await viewer.get("/api/crypto/tunnels")).body.items.map((item: { peerDevice: unknown }) => item.peerDevice)).toEqual([null, null]);
  });
});
