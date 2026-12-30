// Ready-made outputs other tools read (#75). Prometheus HTTP service discovery:
// GET /api/integrations/prometheus. Ansible dynamic inventory: GET /api/integrations/ansible.
// The devices NerdPoll polls over SNMP, in Prometheus's http_sd format: a JSON
// array of {targets, labels}, every label value a string. Synthetic devices
// only: documentation addresses, example.com names, placeholder credentials.
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { groupName } from "../src/consumers/ansible.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const CREDENTIAL_NAME = "Lab SNMP placeholder";

const arista = (name: string, ip: string): FakeAgent =>
  syntheticDevice({
    sysName: name,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "Management1", ip }],
  });

const cisco = (name: string, ip: string): FakeAgent =>
  syntheticDevice({
    sysName: name,
    sysObjectId: "1.3.6.1.4.1.9.1.2694",
    sysDescr: "Cisco IOS XE Software, Version 17.09.04a",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0", ip }],
  });

type Group = { targets: string[]; labels: Record<string, string> };

/** The content types Prometheus's HTTP service discovery accepts (discovery/http/http.go); it also needs exactly 200. */
const PROMETHEUS_CONTENT_TYPE = /^(?:application\/json(;\s*charset=("utf-8"|utf-8))?)$/i;

async function setup() {
  test = await makeTestApp({
    snmpFactory: fakeSnmpFactory({
      "192.0.2.81": arista("core-sw1.example.com", "192.0.2.81"),
      "192.0.2.82": cisco("core-rtr1.example.com", "192.0.2.82"),
      "198.51.100.83": arista("br-sw1.example.com", "198.51.100.83"),
    }),
  });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: CREDENTIAL_NAME, secrets: { secret: COMMUNITY } });
  expect(credential.status, JSON.stringify(credential.body)).toBe(201);
  const network = async (name: string, site: string, targets: string) => {
    const created = await admin.post("/api/networks").send({ name, site, targets, snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.network.id as number;
    expect((await admin.post(`/api/networks/${id}/scan`).send()).status).toBe(202);
    await test!.ctx.discovery.idle();
    return id;
  };
  const core = await network("Core", "HQ", "192.0.2.81-82");
  const branch = await network("Branch", "Branch 1", "198.51.100.83");
  // A device read only over SSH and a cloud resource with an address: neither is an SNMP target.
  const at = "2026-01-01T00:00:00.000Z";
  test.ctx.db.run(
    "INSERT INTO devices (network_id, management_ip, sys_name, vendor, polled_via, status, first_seen_at, last_seen_at, last_polled_at) VALUES (?, '192.0.2.90', 'ssh-only.example.com', 'Cisco', 'ssh', 'up', ?, ?, ?)",
    [core, at, at, at],
  );
  test.ctx.db.run(
    "INSERT INTO devices (network_id, management_ip, sys_name, vendor, polled_via, cloud_resource_id, status, first_seen_at, last_seen_at, last_polled_at) VALUES (?, '203.0.113.91', 'web-1', 'AWS', 'aws', 'i-0placeholder', 'up', ?, ?, ?)",
    [branch, at, at, at],
  );
  const id = (ip: string) => test!.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = ?", [ip])!.id;
  return { admin, core, branch, id };
}

const targets = (body: Group[]) => body.map((group) => group.targets[0]);

describe("Prometheus HTTP service discovery", () => {
  it("lists every SNMP-polled device in Prometheus's format, with its labels", async () => {
    const { admin, core, id } = await setup();
    // An administrator gave the router a role; it shows as a label.
    expect((await admin.patch(`/api/devices/${id("192.0.2.82")}`).send({ role: "router" })).status).toBe(200);

    const res = await admin.get("/api/integrations/prometheus");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(PROMETHEUS_CONTENT_TYPE);
    const body = res.body as Group[];
    // Network then name order; the SSH-only device and the cloud resource are left out.
    expect(targets(body)).toEqual(["198.51.100.83", "192.0.2.82", "192.0.2.81"]);
    expect(body[1]).toEqual({
      targets: ["192.0.2.82"],
      labels: {
        nerdpoll_device: "core-rtr1.example.com",
        nerdpoll_device_id: String(id("192.0.2.82")),
        nerdpoll_network: "Core",
        nerdpoll_site: "HQ",
        nerdpoll_role: "router",
        nerdpoll_vendor: "Cisco",
        nerdpoll_platform: expect.any(String),
        nerdpoll_status: "up",
        nerdpoll_stale: "false",
        nerdpoll_snmp_version: "v2c",
      },
    });
    expect(body[2]!.labels).toMatchObject({ nerdpoll_device: "core-sw1.example.com", nerdpoll_network: "Core", nerdpoll_vendor: "Arista Networks" });
    expect(body[0]!.labels).toMatchObject({ nerdpoll_device: "br-sw1.example.com", nerdpoll_network: "Branch", nerdpoll_site: "Branch 1" });
    // Prometheus's rules: label names [a-zA-Z_][a-zA-Z0-9_]*, never __-prefixed, every value a string.
    for (const group of body) {
      expect(Object.keys(group).sort()).toEqual(["labels", "targets"]);
      expect(group.targets).toHaveLength(1);
      for (const [name, value] of Object.entries(group.labels)) {
        expect(name).toMatch(/^[a-zA-Z_][a-zA-Z0-9_]*$/);
        expect(name.startsWith("__")).toBe(false);
        expect(typeof value).toBe("string");
      }
    }
    // No credential: neither the community nor the credential's name.
    expect(res.text).not.toContain(COMMUNITY);
    expect(res.text).not.toContain(CREDENTIAL_NAME);
    expect(core).toBeGreaterThan(0);
  });

  it("filters by network, status, vendor, and stale devices", async () => {
    const { admin, core, id } = await setup();
    expect(targets((await admin.get(`/api/integrations/prometheus?networkId=${core}`)).body)).toEqual(["192.0.2.82", "192.0.2.81"]);
    // Vendor matches without regard to case.
    expect(targets((await admin.get(`/api/integrations/prometheus?vendor=arista%20networks`)).body)).toEqual(["198.51.100.83", "192.0.2.81"]);
    expect(targets((await admin.get(`/api/integrations/prometheus?vendor=Cisco`)).body)).toEqual(["192.0.2.82"]);

    // A device that stopped answering stays a target, so its checks fail; status=up leaves it out.
    test!.ctx.db.run("UPDATE devices SET status = 'unreachable' WHERE id = ?", [id("192.0.2.81")]);
    const all = (await admin.get("/api/integrations/prometheus")).body as Group[];
    expect(all.find((group) => group.targets[0] === "192.0.2.81")?.labels.nerdpoll_status).toBe("unreachable");
    expect(targets((await admin.get(`/api/integrations/prometheus?status=up`)).body)).toEqual(["198.51.100.83", "192.0.2.82"]);
    expect(targets((await admin.get(`/api/integrations/prometheus?status=unreachable`)).body)).toEqual(["192.0.2.81"]);

    // A stale device carries nerdpoll_stale="true" unless omitStale=true leaves it out.
    test!.ctx.db.run("UPDATE devices SET stale_since = '2026-01-02T00:00:00.000Z' WHERE id = ?", [id("198.51.100.83")]);
    const withStale = (await admin.get("/api/integrations/prometheus")).body as Group[];
    expect(withStale.find((group) => group.targets[0] === "198.51.100.83")?.labels.nerdpoll_stale).toBe("true");
    expect(targets((await admin.get(`/api/integrations/prometheus?omitStale=true`)).body)).toEqual(["192.0.2.82", "192.0.2.81"]);
    expect(targets((await admin.get(`/api/integrations/prometheus?omitStale=false`)).body)).toHaveLength(3);
  });

  it("answers [] when nothing matches, 404 for an unknown network, and 400 for a bad query", async () => {
    const { admin } = await setup();
    const none = await admin.get(`/api/integrations/prometheus?vendor=Juniper`);
    expect(none.status).toBe(200);
    expect(none.headers["content-type"]).toMatch(PROMETHEUS_CONTENT_TYPE);
    expect(none.body).toEqual([]);
    expect((await admin.get(`/api/integrations/prometheus?networkId=9999`)).status).toBe(404);
    for (const bad of ["?unknown=1", "?status=down", "?networkId=abc", "?omitStale=yes", "?vendor="]) {
      expect((await admin.get(`/api/integrations/prometheus${bad}`)).status, bad).toBe(400);
    }
  });

  it("answers [] before any scan", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const res = await admin.get("/api/integrations/prometheus");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("is for any signed-in user and for a viewer API token, and no one else", async () => {
    const { admin } = await setup();
    const viewer = await userAgent(test!, admin);
    const asViewer = await viewer.agent.get("/api/integrations/prometheus");
    expect(asViewer.status).toBe(200);
    expect(asViewer.body).toHaveLength(3);
    // What Prometheus sends: authorization with a viewer token as the bearer.
    const token = await apiToken(test!, admin, "viewer", "Prometheus");
    const asToken = await request(test!.app).get(`/api/integrations/prometheus?status=up`).set("Authorization", `Bearer ${token.secret}`);
    expect(asToken.status).toBe(200);
    expect(asToken.body).toHaveLength(3);
    expect((await request(test!.app).get("/api/integrations/prometheus")).status).toBe(401);
    expect((await request(test!.app).get("/api/integrations/prometheus").set("Authorization", "Bearer np_placeholder-not-a-token")).status).toBe(401);
  });
});

type Inventory = { _meta: { hostvars: Record<string, Record<string, unknown>> } } & Record<string, { hosts: string[] }>;

/** The groups of an inventory, without _meta, by name. */
const groupsOf = (body: Inventory) => Object.fromEntries(Object.entries(body).filter(([name]) => name !== "_meta")) as Record<string, { hosts: string[] }>;

describe("Ansible dynamic inventory", () => {
  it("lists every device polled at an address, in the format of an inventory script's --list, grouped by network, site, role, vendor, and platform", async () => {
    const { admin, core, branch, id } = await setup();
    expect((await admin.patch(`/api/devices/${id("192.0.2.82")}`).send({ role: "router" })).status).toBe(200);
    const res = await admin.get("/api/integrations/ansible");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    const body = res.body as Inventory;

    // Every device read over SNMP or SSH with an address: the SSH-only device too, the cloud resource not.
    expect(Object.keys(body._meta.hostvars).sort()).toEqual(["br-sw1.example.com", "core-rtr1.example.com", "core-sw1.example.com", "ssh-only.example.com"]);
    const platform = test!.ctx.db.get<{ platform: string; model: string; os_version: string }>("SELECT platform, model, os_version FROM devices WHERE id = ?", [id("192.0.2.82")])!;
    expect(body._meta.hostvars["core-rtr1.example.com"]).toEqual({
      ansible_host: "192.0.2.82",
      nerdpoll_device_id: id("192.0.2.82"),
      nerdpoll_network: "Core",
      nerdpoll_site: "HQ",
      nerdpoll_role: "router",
      nerdpoll_vendor: "Cisco",
      nerdpoll_platform: platform.platform,
      // It reports none: NerdPoll knows it by its sysObjectID (#291).
      nerdpoll_model: "Catalyst 9200L stack",
      nerdpoll_os_version: platform.os_version,
      nerdpoll_status: "up",
      nerdpoll_stale: false,
      nerdpoll_polled_via: "snmp",
    });
    expect(body._meta.hostvars["ssh-only.example.com"]).toMatchObject({ ansible_host: "192.0.2.90", nerdpoll_polled_via: "ssh", nerdpoll_network: "Core" });

    // Groups: one per network, site, role, vendor, and platform, each with its hosts in name order; an empty value is no group.
    const groups = groupsOf(body);
    expect(groups.network_core).toEqual({ hosts: ["core-rtr1.example.com", "core-sw1.example.com", "ssh-only.example.com"] });
    expect(groups.network_branch).toEqual({ hosts: ["br-sw1.example.com"] });
    expect(groups.site_hq).toEqual({ hosts: ["core-rtr1.example.com", "core-sw1.example.com"] });
    expect(groups.site_branch_1).toEqual({ hosts: ["br-sw1.example.com"] });
    expect(groups.role_router).toEqual({ hosts: ["core-rtr1.example.com"] });
    expect(groups.vendor_arista_networks).toEqual({ hosts: ["br-sw1.example.com", "core-sw1.example.com"] });
    expect(groups.vendor_cisco).toEqual({ hosts: ["core-rtr1.example.com", "ssh-only.example.com"] });
    expect(groups[groupName("platform", platform.platform)!]?.hosts).toContain("core-rtr1.example.com");
    // Ansible's rules: a group is {hosts} with names Ansible takes without a warning, and every host in a group has hostvars.
    for (const [name, group] of Object.entries(groups)) {
      expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(Object.keys(group)).toEqual(["hosts"]);
      for (const host of group.hosts) expect(body._meta.hostvars[host], `${name} ${host}`).toBeDefined();
    }
    // Every host is in its network's group.
    for (const [host, vars] of Object.entries(body._meta.hostvars)) expect(groups[groupName("network", String(vars.nerdpoll_network))!]?.hosts).toContain(host);
    // No credential: neither the community nor the credential's name.
    expect(res.text).not.toContain(COMMUNITY);
    expect(res.text).not.toContain(CREDENTIAL_NAME);
    expect(core + branch).toBeGreaterThan(0);
  });

  it("filters by network, status, and stale devices, keeps a device with no network, and keeps a host name to one device", async () => {
    const { admin, core, id } = await setup();
    const hosts = async (query: string) => Object.keys(((await admin.get(`/api/integrations/ansible${query}`)).body as Inventory)._meta.hostvars).sort();
    expect(await hosts(`?networkId=${core}`)).toEqual(["core-rtr1.example.com", "core-sw1.example.com", "ssh-only.example.com"]);

    test!.ctx.db.run("UPDATE devices SET status = 'unreachable' WHERE id = ?", [id("192.0.2.81")]);
    expect(await hosts("?status=up")).toEqual(["br-sw1.example.com", "core-rtr1.example.com", "ssh-only.example.com"]);
    expect(await hosts("?status=unreachable")).toEqual(["core-sw1.example.com"]);

    test!.ctx.db.run("UPDATE devices SET stale_since = '2026-01-02T00:00:00.000Z' WHERE id = ?", [id("198.51.100.83")]);
    expect(((await admin.get("/api/integrations/ansible")).body as Inventory)._meta.hostvars["br-sw1.example.com"]?.nerdpoll_stale).toBe(true);
    expect(await hosts("?omitStale=true")).toEqual(["core-rtr1.example.com", "core-sw1.example.com", "ssh-only.example.com"]);

    // A device whose network was deleted stays a host, with no network group.
    test!.ctx.db.run("UPDATE devices SET network_id = NULL WHERE id = ?", [id("192.0.2.82")]);
    const orphaned = (await admin.get("/api/integrations/ansible")).body as Inventory;
    expect(orphaned._meta.hostvars["core-rtr1.example.com"]).toMatchObject({ ansible_host: "192.0.2.82", nerdpoll_network: "" });
    expect(Object.keys(orphaned).filter((name) => name.startsWith("network_")).sort()).toEqual(["network_branch", "network_core"]);
    expect(orphaned.network_core!.hosts).not.toContain("core-rtr1.example.com");
    expect(orphaned.vendor_cisco!.hosts).toContain("core-rtr1.example.com");

    // Two devices with one name, in any case: each host gets its device ID, so neither stands for the other.
    test!.ctx.db.run("UPDATE devices SET sys_name = 'Core-SW1.example.com' WHERE id = ?", [id("198.51.100.83")]);
    const both = (await admin.get("/api/integrations/ansible")).body as Inventory;
    const twins = [`Core-SW1.example.com_${id("198.51.100.83")}`, `core-sw1.example.com_${id("192.0.2.81")}`];
    for (const host of twins) expect(Object.keys(both._meta.hostvars)).toContain(host);
    expect(both._meta.hostvars[twins[0]!]?.ansible_host).toBe("198.51.100.83");
    expect(both._meta.hostvars["core-sw1.example.com"]).toBeUndefined();
  });

  it("answers an empty inventory before any scan, 404 for an unknown network, and 400 for a bad query", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const empty = await admin.get("/api/integrations/ansible");
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ _meta: { hostvars: {} } });
    expect((await admin.get("/api/integrations/ansible?networkId=9999")).status).toBe(404);
    for (const bad of ["?unknown=1", "?status=down", "?networkId=abc", "?omitStale=yes", "?vendor=Cisco"]) {
      expect((await admin.get(`/api/integrations/ansible${bad}`)).status, bad).toBe(400);
    }
  });

  it("is for any signed-in user and for a viewer API token, and no one else", async () => {
    const { admin } = await setup();
    const viewer = await userAgent(test!, admin);
    expect(Object.keys((await viewer.agent.get("/api/integrations/ansible")).body._meta.hostvars)).toHaveLength(4);
    const token = await apiToken(test!, admin, "viewer", "Ansible");
    const asToken = await request(test!.app).get("/api/integrations/ansible").set("Authorization", `Bearer ${token.secret}`);
    expect(asToken.status).toBe(200);
    expect(Object.keys(asToken.body._meta.hostvars)).toHaveLength(4);
    expect((await request(test!.app).get("/api/integrations/ansible")).status).toBe(401);
  });

  it("makes names safe for Ansible groups", () => {
    expect(groupName("network", "HQ campus")).toBe("network_hq_campus");
    expect(groupName("vendor", "Arista Networks")).toBe("vendor_arista_networks");
    expect(groupName("platform", "Cisco IOS-XE")).toBe("platform_cisco_ios_xe");
    expect(groupName("site", "  Zürich / DC-2 ")).toBe("site_zurich_dc_2");
    expect(groupName("role", "")).toBeNull();
    expect(groupName("role", "---")).toBeNull();
  });
});
