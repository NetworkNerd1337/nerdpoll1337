// IPsec tunnels between devices (#334): read over SNMP and SSH, joined at both ends from stored data, drawn as a link,
// and rated by the algorithms in use. Synthetic devices only (ipsecLab.ts).
import { afterEach, describe, expect, it } from "vitest";
import { cipherName, collectIpsec, hashName, mergeTunnels, parseFortiIpsec, parseIosIpsec, parseJunosIpsec, parsePanosIpsec, type IpsecTunnelSnapshot } from "../src/discovery/ipsec.js";
import { PROFILES, READ_ONLY } from "../src/discovery/sshProfiles.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, sshPortProbe, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";
import { FORTI_IPSEC, IOS_IKEV2, IOS_IPSEC, IOS_ISAKMP, JUNOS_IKE, JUNOS_IPSEC, PANOS_IKE, PANOS_IPSEC, setCiscoIpsec, setFortiIpsec, setJuniperIpsec } from "./ipsecLab.js";
import { IOS_REFUSAL, SSH_DEPTH_DEVICES } from "./sshDepthLab.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const HOST = "192.0.2.61";
const IOS = { sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, C3900 Software (C3900-UNIVERSALK9-M), Version 15.7(3)M8" };
const JUNOS = { sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.135", sysDescr: "Juniper Networks, Inc. srx345 internet router, kernel JUNOS 21.4R3" };
const FORTIGATE = { sysObjectId: "1.3.6.1.4.1.12356.101.1.1000", sysDescr: "" };
type Facts = { sysObjectId: string; sysDescr: string };
const agentOf = (facts: Facts) => syntheticDevice({ sysName: "vpn1", ...facts, community: COMMUNITY, interfaces: [] });
const read = (agent: FakeAgent, facts: Facts) => collectIpsec(fakeSnmpFactory({ [HOST]: agent })(HOST, { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 }), facts);

/** One line for each tunnel: `name local>remote state v2 cipher/hash/group esp cipher/hash`. */
const lines = (tunnels: IpsecTunnelSnapshot[] | undefined) =>
  tunnels?.map((item) => `${item.name || "-"} ${item.localAddress || "?"}>${item.remoteAddress} ${item.up === null ? "?" : item.up ? "up" : "down"} v${item.ikeVersion} ${item.ike.encryption}/${item.ike.integrity}/${item.ike.group ?? ""} esp ${item.esp.encryption}/${item.esp.integrity}`);

describe("the names of algorithms", () => {
  it("reads every vendor's spelling, and gives none to what it does not know", () => {
    expect(["esp-256-aes", "esp-aes", "aes-cbc (256 bits)", "aes256-cbc", "A128", "AES-CBC, keysize: 256", "3des-cbc", "esp-3des", "esp-des", "G256", "aes256-gcm", "esp-gcm 256", "esp-null", "esp-gmac 256", "chacha20poly1305", "seed-cbc"].map(cipherName)).toEqual([
      "AES-CBC-256", "AES-CBC-128", "AES-CBC-256", "AES-CBC-256", "AES-CBC-128", "AES-CBC-256", "3DES", "3DES", "DES", "AES-GCM-256", "AES-GCM-256", "AES-GCM-256", "NULL", "NULL", "CHACHA20-POLY1305", "",
    ]);
    expect(["esp-sha-hmac", "hmac-sha1-96", "SHA512", "hmac-sha256-128", "esp-sha384-hmac", "sha2-256", "esp-md5-hmac", ""].map(hashName)).toEqual(["SHA1", "SHA1", "SHA2-512", "SHA2-256", "SHA2-384", "SHA2-256", "MD5", ""]);
  });
});

describe("tunnels over SNMP", () => {
  it("reads Cisco's, and leaves out an algorithm its MIB has no name for", async () => {
    const agent = setCiscoIpsec(agentOf(IOS), [
      { local: HOST, remote: "198.51.100.61" },
      { local: HOST, remote: "198.51.100.62", group: 14, cipher: 7, hash: 6, espCipher: 12, espHash: 5 },
      { local: HOST, remote: "198.51.100.63", ipsec: false },
    ]);
    expect(lines(await read(agent, IOS))).toEqual(["- 192.0.2.61>198.51.100.61 up v0 3DES/SHA1/2 esp 3DES/SHA1", "- 192.0.2.61>198.51.100.62 up v0 // esp /", "- 192.0.2.61>198.51.100.63 down v0 3DES/SHA1/2 esp /"]);
  });

  it("reads a FortiGate's phase 2 pairs as one tunnel, up when one of them is", async () => {
    const row = { name: "to-hq", local: HOST, remote: "198.51.100.61" };
    const agent = setFortiIpsec(agentOf(FORTIGATE), [{ ...row, phase2: "a", up: false }, { ...row, phase2: "b", up: true }, { name: "to-lab", phase2: "a", local: HOST, remote: "198.51.100.62", up: false }]);
    expect(lines(await read(agent, FORTIGATE))).toEqual(["to-hq 192.0.2.61>198.51.100.61 up v0 // esp /", "to-lab 192.0.2.61>198.51.100.62 down v0 // esp /"]);
  });

  it("reads an SRX's, by the gateway's address in the index", async () => {
    const agent = setJuniperIpsec(agentOf(JUNOS), [{ name: "to-branch", local: HOST, remote: "198.51.100.61", mode: 3, cipher: 6, hash: 3 }, { name: "to-lab", local: HOST, remote: "198.51.100.62", mode: 1, cipher: 2, hash: 2, ikeUp: false, ipsec: false }]);
    expect(lines(await read(agent, JUNOS))).toEqual(["to-branch 192.0.2.61>198.51.100.61 up v2 AES-CBC-256/SHA2-256/ esp /", "- 192.0.2.61>198.51.100.62 down v1 3DES/SHA1/ esp /"]);
  });

  it("tells a device with no tunnels from one that did not answer, and asks no other vendor's", async () => {
    expect(await read(agentOf(FORTIGATE), FORTIGATE)).toEqual([]);
    const quiet = agentOf(IOS);
    quiet.silentTables = ["1.3.6.1.4.1.9.9.171.1.2.3.1.8"];
    expect(await read(quiet, IOS)).toBeUndefined();
    const arista = { sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050", sysDescr: "Arista Networks EOS version 4.32.1F" };
    expect(await read(agentOf(arista), arista)).toBeUndefined();
  });
});

describe("tunnels over SSH", () => {
  it("reads IOS's three commands together", () => {
    expect(lines(parseIosIpsec([IOS_IPSEC, IOS_IKEV2, IOS_ISAKMP]))).toEqual([
      "Tunnel10 203.0.113.80>203.0.113.85 up v1 // esp 3DES/SHA1",
      "Tunnel20 203.0.113.80>198.51.100.77 up v2 AES-CBC-256/SHA2-512/19 esp AES-GCM-256/",
      "Tunnel30 203.0.113.80>198.51.100.78 down v0 // esp /",
    ]);
  });

  it("reads Junos's, FortiOS's, and PAN-OS's", () => {
    expect(lines(parseJunosIpsec([JUNOS_IPSEC, JUNOS_IKE]))).toEqual(["to-branch 192.0.2.61>198.51.100.61 up v2 AES-CBC-256/SHA2-256/20 esp AES-CBC-256/SHA2-256", "to-lab 192.0.2.61>198.51.100.62 down v1 // esp /"]);
    expect(parseJunosIpsec([JUNOS_IPSEC, JUNOS_IKE])!.map((item) => item.interface)).toEqual(["st0.3", "st0.4"]);
    expect(lines(parseFortiIpsec([FORTI_IPSEC]))).toEqual(["to-cat1 ?>203.0.113.80 up v0 // esp /", "to-depot ?>198.51.100.79 down v0 // esp /"]);
    // PAN-OS writes a group and a post-quantum exchange after the cipher, with spaces between.
    expect(lines(parsePanosIpsec([PANOS_IPSEC, PANOS_IKE]))).toEqual(["branch ?>198.51.100.63 up v1 AES-CBC-128/SHA1/2 esp AES-CBC-128/SHA1", "campus:any ?>198.51.100.64 up v2 AES-CBC-256/SHA2-384/20 esp AES-GCM-256/"]);
  });

  it("keeps no SPI, sends only commands that read, and says nothing when a device refused them", () => {
    const all = JSON.stringify([parseIosIpsec([IOS_IPSEC, IOS_IKEV2, IOS_ISAKMP]), parseJunosIpsec([JUNOS_IPSEC, JUNOS_IKE]), parsePanosIpsec([PANOS_IPSEC, PANOS_IKE])]);
    expect(all).not.toMatch(/dec0de|deadbeef|37371816/i);
    for (const profile of Object.values(PROFILES)) for (const command of profile.ipsec?.commands ?? []) expect(command).toMatch(READ_ONLY);
    for (const command of ["diagnose vpn tunnel list", "diagnose lldprx neighbor clear", "diagnose debug enable", "show vpn ike-sa; clear"]) expect(command).not.toMatch(READ_ONLY);
    for (const parse of [parseIosIpsec, parseJunosIpsec, parsePanosIpsec, parseFortiIpsec]) expect(parse([IOS_REFUSAL, IOS_REFUSAL, IOS_REFUSAL])).toBeUndefined();
    expect(parseIosIpsec(["No SAs found", "", ""])).toEqual([]);
  });

  it("joins what SNMP and SSH say of one tunnel", () => {
    const ssh = parseIosIpsec([IOS_IPSEC, IOS_IKEV2, IOS_ISAKMP])!;
    const snmp = { ...ssh[0]!, source: "snmp" as const, name: "", interface: "", ike: { encryption: "3DES", integrity: "SHA1", group: 2 }, esp: { encryption: "", integrity: "" } };
    const other = { ...snmp, remoteAddress: "198.51.100.99" };
    expect(lines(mergeTunnels([snmp, other], ssh))).toEqual([
      "Tunnel10 203.0.113.80>203.0.113.85 up v1 3DES/SHA1/2 esp 3DES/SHA1",
      "Tunnel20 203.0.113.80>198.51.100.77 up v2 AES-CBC-256/SHA2-512/19 esp AES-GCM-256/",
      "Tunnel30 203.0.113.80>198.51.100.78 down v0 // esp /",
      "- 203.0.113.80>198.51.100.99 up v1 3DES/SHA1/2 esp /",
    ]);
    expect(mergeTunnels([snmp], undefined)).toEqual([snmp]);
    expect(mergeTunnels(undefined, undefined)).toBeUndefined();
  });
});

describe("tunnels in the inventory", () => {
  it("lists one tunnel once for both of its ends, links them, rates what is in use, and forgets one that is gone", async () => {
    const outputs: Record<string, Record<string, string>> = { "203.0.113.80": { ...SSH_DEPTH_DEVICES["203.0.113.80"]!.outputs }, "203.0.113.85": { ...SSH_DEPTH_DEVICES["203.0.113.85"]!.outputs } };
    test = await makeTestApp({
      tcpProbe: sshPortProbe,
      sshRunner: {
        run: async (host, _port, _credential, commands) => {
          const device = SSH_DEPTH_DEVICES[host]!;
          return { hostKey: device.hostKey, outputs: Object.fromEntries(commands.map((command) => [command, outputs[host]![command] ?? device.refusal])) };
        },
      },
    });
    const admin = await adminAgent(test);
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const ids: number[] = [];
    // The two ends are in two networks: a tunnel is one all the same.
    for (const [name, targets] of [["East", "203.0.113.80"], ["West", "203.0.113.85"]]) {
      const made = await admin.post("/api/networks").send({ name, targets, sshDiscovery: true, sshCredentialIds: [ssh.body.credential.id] });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      ids.push(made.body.network.id);
    }
    const scan = async () => {
      for (const id of ids) await admin.post(`/api/networks/${id}/scan`).send();
      await test!.ctx.discovery.idle();
    };
    await scan();
    const list = (await admin.get("/api/devices")).body.items as { id: number; name: string }[];
    const [cat, forti] = ["sd-cat1", "sd-fg1"].map((name) => list.find((item) => item.name === name)!.id) as [number, number];

    const all = (await admin.get("/api/crypto/device-tunnels")).body;
    expect(all.counts).toEqual({ all: 4, up: 2, down: 2, weak: 1 });
    expect(all.items).toHaveLength(4);
    expect(all.items[0]).toMatchObject({
      a: { deviceId: cat, name: "Tunnel10", address: "203.0.113.80", networkName: "East", state: "up" },
      b: { deviceId: forti, name: "to-cat1", interface: "to-cat1", networkName: "West", state: "up", listed: true, cloud: false },
      state: "up", ikeVersion: 1, esp: { encryption: "3DES", integrity: "SHA1" }, weak: ["IKEv1", "ESP 3DES", "ESP SHA1"],
    });
    const total = async (query: string) => (await admin.get(`/api/crypto/device-tunnels?${query}`)).body.total;
    expect(await total("state=weak")).toBe(1);
    expect(await total("state=down")).toBe(2);
    expect(await total(`networkId=${ids[1]}`)).toBe(2);
    expect(await total(`deviceId=${forti}`)).toBe(2);
    expect(await total("q=ecp-256")).toBe(1);
    expect((await admin.get("/api/crypto/device-tunnels?status=weak")).status).toBe(400);

    // Each page has the tunnel from its own end.
    const page = (await admin.get(`/api/devices/${forti}`)).body.ipsecTunnels;
    expect(page[0]).toMatchObject({ a: { deviceId: forti, name: "to-cat1" }, b: { deviceId: cat, name: "Tunnel10" }, remoteAddress: "203.0.113.80" });
    expect((await admin.get(`/api/devices/${cat}/export.csv?table=ipsecTunnels`)).text).toContain("Tunnel10,Tunnel10,203.0.113.80,203.0.113.85,sd-fg1,up,1,,,,3DES,SHA1,IKEv1; ESP 3DES; ESP SHA1");

    // One finding, about the tunnel that is up with weak algorithms, in the list of either end.
    for (const device of [cat, forti]) {
      const found = (await admin.get(`/api/crypto/findings?rule=ipsec-weak&deviceId=${device}`)).body.items;
      expect(found).toMatchObject([{ severity: "high", label: "sd-cat1 Tunnel10 to 203.0.113.85", detail: "IKEv1, ESP 3DES, ESP SHA1", target: { kind: "tunnel", peerDeviceId: forti } }]);
    }
    const known = (await admin.get(`/api/crypto/known?kind=ipsec&deviceId=${cat}`)).body.items;
    expect(known.map((item: { subject: string; detail: string; tone: string }) => `${item.subject}: ${item.detail} ${item.tone}`)).toEqual([
      "IPsec tunnel Tunnel10 to sd-fg1: IKEv1; ESP 3DES, SHA1, up, as the device reports it warn",
      "IPsec tunnel Tunnel20 to 198.51.100.77: IKEv2 AES-CBC-256, SHA2-512, ECP-256 (19); ESP AES-GCM-256, up, as the device reports it ok",
      "IPsec tunnel Tunnel30 to 198.51.100.78: Algorithms not known, down, as the device reports it ",
    ]);

    // In one network, the two are linked.
    expect((await admin.delete(`/api/networks/${ids[1]}`)).status).toBe(200);
    expect((await admin.put(`/api/networks/${ids[0]}`).send({ name: "East", targets: "203.0.113.80\n203.0.113.85", sshDiscovery: true, sshCredentialIds: [ssh.body.credential.id] })).status).toBe(200);
    ids.pop();
    await scan();
    const links = async () => ((await admin.get(`/api/devices/${cat}`)).body.links as { kind: string; localInterface: string; remoteName: string; remoteInterface: string }[]).filter((item) => item.kind === "ipsec");
    expect(await links()).toEqual([expect.objectContaining({ localInterface: "Tunnel10", remoteName: "sd-fg1", remoteInterface: "to-cat1", label: "IPsec tunnel", inferred: false })]);

    // A refused command keeps what is stored; an answer without the tunnel takes it away.
    delete outputs["203.0.113.80"]!["show crypto ipsec sa"];
    delete outputs["203.0.113.80"]!["show crypto ikev2 sa"];
    delete outputs["203.0.113.80"]!["show crypto isakmp sa"];
    await scan();
    expect(await links()).toHaveLength(1);
    outputs["203.0.113.80"]!["show crypto ipsec sa"] = "No SAs found";
    outputs["203.0.113.85"]!["get vpn ipsec tunnel summary"] = FORTI_IPSEC.split("\n")[1]!;
    await scan();
    expect(await links()).toEqual([]);
    expect(await total(`deviceId=${cat}`)).toBe(0);
  });
});
