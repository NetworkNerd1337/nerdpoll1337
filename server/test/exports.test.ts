// Inventory exports (#104): CSV and JSON of every list, with the list's filters,
// formula guarding, an audit entry each, and no secret in any of them.
import { afterEach, describe, expect, it } from "vitest";
import { switchportCell } from "../src/exports.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

const CORE = syntheticDevice({
  sysName: "core1.example.com",
  sysObjectId: "1.3.6.1.4.1.9.1.2494",
  sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.9.4",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1", ip: "192.0.2.1" },
    { ifIndex: 2, name: "=HYPERLINK(\"http://example.com\")" },
    { ifIndex: 3, name: "GigabitEthernet1/0/3" },
  ],
  lldp: [{ localPort: 1, remoteName: "access1.example.com", remotePort: "Ethernet1", remoteIp: "192.0.2.2" }],
  bgp: [{ remote: "198.51.100.9", as: 64500, state: 6, local: "198.51.100.8" }],
});
const ACCESS = syntheticDevice({
  sysName: "access1.example.com",
  sysObjectId: "1.3.6.1.4.1.30065.1.3011",
  sysDescr: "Arista Networks EOS version 4.30.1F",
  interfaces: [{ ifIndex: 1, name: "Ethernet1", ip: "192.0.2.2" }],
  lldp: [{ localPort: 1, remoteName: "core1.example.com", remotePort: "GigabitEthernet1/0/1", remoteIp: "192.0.2.1" }],
});

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const SNMP_SECRET = "placeholder-community-exports";
const SSH_SECRET = "Placeholder-Ssh-Password-1";

/** Two devices in one scanned network, an SNMP and an SSH credential, and a viewer. */
async function lab() {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": { ...CORE, community: SNMP_SECRET }, "192.0.2.2": { ...ACCESS, community: SNMP_SECRET } }) });
  const admin = await adminAgent(test);
  const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab SNMP", secrets: { secret: SNMP_SECRET } });
  expect(snmp.status).toBe(201);
  const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: SSH_SECRET } });
  expect(ssh.status, JSON.stringify(ssh.body)).toBe(201);
  const network = await admin
    .post("/api/networks")
    .send({ name: "Lab", site: "HQ", targets: "192.0.2.1-192.0.2.2", snmpCredentialIds: [snmp.body.credential.id], sshCredentialIds: [ssh.body.credential.id] });
  expect(network.status).toBe(201);
  const networkId = network.body.network.id as number;
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status).toBe(202);
  await test.ctx.discovery.idle();
  const devices = (await admin.get("/api/devices?sort=name")).body.items as { id: number; name: string }[];
  const id = (name: string) => devices.find((device) => device.name === name)!.id;
  const { agent: viewer } = await userAgent(test, admin);
  return { admin, viewer, networkId, snmpId: snmp.body.credential.id as number, core: id("core1.example.com"), access: id("access1.example.com") };
}

const lines = (text: string) => text.trimEnd().split("\r\n");
async function auditDetails(admin: Awaited<ReturnType<typeof lab>>["admin"], action: string) {
  return ((await admin.get(`/api/audit?search=${action}`)).body.items as { action: string; detail: string }[])
    .filter((item) => item.action === action)
    .map((item) => item.detail);
}

describe("device exports", () => {
  it("exports the device list as JSON with the list's filters, and is audited", async () => {
    const { admin, viewer } = await lab();
    const answer = await viewer.get("/api/devices/export.json?search=core1");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-type"]).toMatch(/^application\/json/);
    expect(answer.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-devices.json"');
    expect(answer.body).toMatchObject({ format: "nerdpoll-devices", schemaVersion: 1, count: 1 });
    expect(answer.body.devices).toHaveLength(1);
    expect(answer.body.devices[0]).toMatchObject({ name: "core1.example.com", managementIp: "192.0.2.1", networkName: "Lab", vendor: "Cisco" });
    expect(Date.parse(answer.body.exportedAt)).not.toBeNaN();
    expect(JSON.stringify(answer.body)).not.toContain(SNMP_SECRET);

    const all = await admin.get("/api/devices/export.json?sort=name&dir=desc");
    expect(all.body.devices.map((device: { name: string }) => device.name)).toEqual(["core1.example.com", "access1.example.com"]);
    expect((await admin.get("/api/devices/export.json?page=2")).status).toBe(400);
    expect(await auditDetails(admin, "device.export")).toEqual(["2 rows, JSON", "1 rows, JSON"]);
  });

  it("exports every interface of the devices a filter matches, neutralizing formulas", async () => {
    const { admin, viewer } = await lab();
    const answer = await viewer.get("/api/devices/interfaces.csv?sort=name");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-type"]).toMatch(/^text\/csv/);
    expect(answer.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-interfaces.csv"');
    const rows = lines(answer.text);
    expect(rows[0]).toBe("device,managementIp,network,ifIndex,name,description,alias,type,adminStatus,operStatus,speedMbps,mtu,mac,ipv4,ipv6,vrf,memberOf,switchport");
    // access1 first (sorted by name), then core1's three ports by ifIndex.
    expect(rows.slice(1).map((row) => row.split(",").slice(0, 4).join(","))).toEqual([
      "access1.example.com,192.0.2.2,Lab,1",
      "core1.example.com,192.0.2.1,Lab,1",
      "core1.example.com,192.0.2.1,Lab,2",
      "core1.example.com,192.0.2.1,Lab,3",
    ]);
    expect(rows[2]).toContain(",GigabitEthernet1/0/1,");
    expect(rows[2]).toContain(",192.0.2.1/24,");
    // A name a device sent that looks like a formula is written as text.
    expect(rows[3]).toContain(`,"'=HYPERLINK(""http://example.com"")",`);

    const filtered = lines((await viewer.get("/api/devices/interfaces.csv?search=access1")).text);
    expect(filtered).toHaveLength(2);
    expect((await viewer.get("/api/devices/interfaces.csv?pageSize=10")).status).toBe(400);
    expect(await auditDetails(admin, "interface.export")).toEqual(["1 rows", "4 rows"]);
  });

  it("exports the endpoints learned at the edge of the devices a filter matches", async () => {
    const { admin, viewer, core, access } = await lab();
    const now = "2026-12-01T00:00:00.000Z";
    for (const [deviceId, port, mac, ips] of [
      [access, "Ethernet7", "00:00:5e:00:53:01", "192.0.2.50"],
      [core, "GigabitEthernet1/0/3", "00:00:5e:00:53:02", ""],
      [access, "Ethernet3", "00:00:5e:00:53:03", "192.0.2.51,2001:db8::51"],
    ] as const) {
      test!.ctx.db.run("INSERT INTO endpoints (device_id, interface, vlan, mac, ips, first_seen_at, last_seen_at) VALUES (?, ?, 10, ?, ?, ?, ?)", [deviceId, port, mac, ips, now, now]);
    }
    const answer = await viewer.get("/api/devices/endpoints.csv?sort=name");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-endpoints.csv"');
    expect(lines(answer.text)).toEqual([
      "device,managementIp,network,interface,vlan,mac,ips,firstSeenAt,lastSeenAt",
      `access1.example.com,192.0.2.2,Lab,Ethernet3,10,00:00:5e:00:53:03,192.0.2.51 2001:db8::51,${now},${now}`,
      `access1.example.com,192.0.2.2,Lab,Ethernet7,10,00:00:5e:00:53:01,192.0.2.50,${now},${now}`,
      `core1.example.com,192.0.2.1,Lab,GigabitEthernet1/0/3,10,00:00:5e:00:53:02,,${now},${now}`,
    ]);
    // The device search matches an endpoint's MAC, as on the Devices page.
    expect(lines((await viewer.get("/api/devices/endpoints.csv?search=00:00:5e:00:53:02")).text)).toHaveLength(2);
    expect(await auditDetails(admin, "endpoint.export")).toEqual(["1 rows", "3 rows"]);
  });

  it("exports each table of a device's page", async () => {
    const { admin, viewer, core } = await lab();
    const get = async (table: string) => {
      const answer = await viewer.get(`/api/devices/${core}/export.csv?table=${table}`);
      expect(answer.status, `${table}: ${answer.text}`).toBe(200);
      return answer;
    };
    const interfaces = await get("interfaces");
    expect(interfaces.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-core1.example.com-interfaces.csv"');
    expect(lines(interfaces.text)[0]).toBe("ifIndex,name,description,alias,type,adminStatus,operStatus,speedMbps,mtu,mac,ipv4,ipv6,vrf,memberOf,switchport");
    expect(lines(interfaces.text)).toHaveLength(4);

    const neighbors = lines((await get("neighbors")).text);
    expect(neighbors[0]).toBe("protocol,localInterface,remoteName,remoteInterface,remotePlatform,remoteIp,remoteChassisId,remoteCapabilities,source");
    expect(neighbors[1]).toMatch(/^lldp,GigabitEthernet1\/0\/1,access1\.example\.com,Ethernet1,/);

    const peers = lines((await get("routingPeers")).text);
    expect((await get("routingPeers")).headers["content-disposition"]).toBe('attachment; filename="nerdpoll-core1.example.com-routing-peers.csv"');
    expect(peers[0]).toBe("protocol,localInterface,localAddress,remoteAddress,remoteId,remoteAs,state,up,vrf,source");
    expect(peers[1]).toMatch(/^bgp,,198\.51\.100\.8,198\.51\.100\.9,198\.51\.100\.9,64500,Established,yes,,snmp$/);

    const links = lines((await get("links")).text);
    expect(links[0]).toBe("kind,localInterface,remoteName,remoteInterface,inferred,label,members,blocked");
    expect(links.slice(1).some((row) => row.includes(",access1.example.com,Ethernet1,"))).toBe(true);

    expect(lines((await get("vlans")).text)).toEqual(["id,name"]);
    expect(lines((await get("endpoints")).text)).toEqual(["interface,vlan,mac,ips,firstSeenAt,lastSeenAt"]);

    expect((await viewer.get(`/api/devices/${core}/export.csv`)).status).toBe(400);
    expect((await viewer.get(`/api/devices/${core}/export.csv?table=secrets`)).status).toBe(400);
    expect((await viewer.get("/api/devices/999999/export.csv?table=interfaces")).status).toBe(404);
    expect((await auditDetails(admin, "device.table_export"))[0]).toBe("endpoints: 0 rows");
  });

  it("writes a switch port in words", () => {
    expect(switchportCell(null)).toBe("");
    expect(switchportCell({ mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null })).toBe("access 10");
    expect(switchportCell({ mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: null })).toBe("trunk all");
    expect(switchportCell({ mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [10, 20] })).toBe("trunk 10 20 native 1");
    expect(switchportCell({ mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [] })).toBe("trunk none");
  });
});

describe("list exports", () => {
  it("exports networks with their credentials by name, never a credential", async () => {
    const { admin, viewer } = await lab();
    const answer = await viewer.get("/api/networks/export.csv");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-networks.csv"');
    const rows = lines(answer.text);
    expect(rows[0]).toBe(
      "name,kind,site,description,targets,exclusions,cloudScope,snmpCredentials,sshCredentials,cloudCredential,deviceCount,scheduleEnabled,scheduleMinutes,nextRunAt,lastRunAt,lastRunStatus,staleAfterDays,removeAfterDays,cryptoAllowed,cryptoUdp,cryptoPortTier,cryptoAuthorizedBy,rescanOnMessages",
    );
    expect(rows[1]).toMatch(/^Lab,devices,HQ,,192\.0\.2\.1-192\.0\.2\.2,,,Lab SNMP,Lab SSH,,2,no,/);
    expect(rows[1]).toContain(",completed,");
    expect(answer.text).not.toContain(SNMP_SECRET);
    expect(answer.text).not.toContain(SSH_SECRET);
    expect((await viewer.get("/api/networks/export.csv?page=1")).status).toBe(400);
    expect(await auditDetails(admin, "network.export")).toEqual(["1 rows"]);
  });

  it("exports scan runs, newest first, with the network filter", async () => {
    const { admin, viewer, networkId, snmpId } = await lab();
    const other = await admin.post("/api/networks").send({ name: "Other", targets: "198.51.100.1", snmpCredentialIds: [snmpId] });
    expect(other.status).toBe(201);
    expect((await admin.post(`/api/networks/${other.body.network.id}/scan`).send()).status).toBe(202);
    await test!.ctx.discovery.idle();
    const all = lines((await viewer.get("/api/scans/export.csv")).text);
    expect(all[0]).toBe("id,network,trigger,requestedBy,status,createdAt,startedAt,finishedAt,hostsTotal,hostsDone,devicesFound,devicesNew,changeCount,changeSummary,error");
    expect(all.slice(1).map((row) => row.split(",")[1])).toEqual(["Other", "Lab"]);
    const lab1 = await viewer.get(`/api/scans/export.csv?networkId=${networkId}`);
    expect(lab1.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-scans.csv"');
    expect(lines(lab1.text)).toHaveLength(2);
    expect(lines(lab1.text)[1]).toMatch(/,Lab,manual,admin,completed,.*,2,2,2,2,/);
    expect((await viewer.get("/api/scans/export.csv?pageSize=10")).status).toBe(400);
    expect(await auditDetails(admin, "scan.export")).toEqual(["1 rows", "2 rows"]);
  });

  it("exports the audit log to an administrator only, with its search", async () => {
    const { admin, viewer } = await lab();
    expect((await viewer.get("/api/audit/export.csv")).status).toBe(403);
    const answer = await admin.get("/api/audit/export.csv?search=credential.create");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-audit.csv"');
    const rows = lines(answer.text);
    expect(rows[0]).toBe("at,username,action,target,detail,ip");
    expect(rows.slice(1).map((row) => row.split(",").slice(1, 4).join(","))).toEqual(["admin,credential.create,Lab SSH", "admin,credential.create,Lab SNMP"]);
    // The export is recorded after it is read, so it does not list itself.
    expect(answer.text).not.toContain("audit.export");
    expect(await auditDetails(admin, "audit.export")).toEqual(["2 rows"]);
  });

  it("exports users to an administrator only, with no password, MFA secret, or recovery code", async () => {
    const { admin, viewer } = await lab();
    expect((await viewer.get("/api/users/export.csv")).status).toBe(403);
    const answer = await admin.get("/api/users/export.csv");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-users.csv"');
    const rows = lines(answer.text);
    expect(rows[0]).toBe("username,firstName,lastName,email,phone,role,builtin,disabled,locked,mfaEnabled,mustChangePassword,lastLoginAt,passwordChangedAt,createdAt");
    expect(rows.slice(1).map((row) => row.split(",")[0]).sort()).toEqual(["admin", "viewer"]);
    expect(rows.find((row) => row.startsWith("admin,"))).toMatch(/,admin,yes,no,no,yes,no,/);
    const stored = test!.ctx.db.all<{ password_hash: string; mfa_secret_enc: string | null }>("SELECT password_hash, mfa_secret_enc FROM users");
    for (const row of stored) {
      expect(answer.text).not.toContain(row.password_hash);
      if (row.mfa_secret_enc) expect(answer.text).not.toContain(row.mfa_secret_enc);
    }
    expect(answer.text).not.toMatch(/scrypt|password_hash|totp|recovery/i);
    expect(await auditDetails(admin, "user.export")).toEqual(["2 rows"]);
  });

  it("exports credentials to an administrator only: whether a secret is set, never the secret", async () => {
    const { admin, viewer } = await lab();
    expect((await viewer.get("/api/credentials/export.csv")).status).toBe(403);
    const answer = await admin.get("/api/credentials/export.csv");
    expect(answer.status).toBe(200);
    expect(answer.headers["content-disposition"]).toBe('attachment; filename="nerdpoll-credentials.csv"');
    expect(lines(answer.text)).toEqual([
      "name,kind,description,username,snmpLevel,authProtocol,privProtocol,secretSet,usedBy,createdAt,updatedAt,deviceCount,protection",
      expect.stringMatching(/^Lab SNMP,snmp_v2c,,,,,,yes,Lab,/),
      expect.stringMatching(/^Lab SSH,ssh,,netops,,,,yes,Lab,/),
    ]);
    expect(answer.text).not.toContain(SNMP_SECRET);
    expect(answer.text).not.toContain(SSH_SECRET);
    const encrypted = test!.ctx.db.all<{ secret_enc: string | null }>("SELECT secret_enc FROM credentials");
    for (const row of encrypted) if (row.secret_enc) expect(answer.text).not.toContain(String(row.secret_enc).slice(0, 24));
    expect(await auditDetails(admin, "credential.export")).toEqual(["2 rows"]);
  });
});
