// Configuration backups (#134): a scan reads each device's running configuration over SSH, keeps it encrypted
// when its masked text changed, records the change, and serves it masked; only an administrator downloads it as
// printed, and that is audited. Synthetic devices behind the SNMP and SSH seams, documentation addresses,
// example.com names, and LABSECRET placeholder secrets only.
import { afterEach, describe, expect, it } from "vitest";
import { configProblem } from "../src/configs/store.js";
import { HostKeyMismatchError, MAX_OUTPUT, type SshRunner } from "../src/discovery/ssh.js";
import { PROFILES, READ_ONLY } from "../src/discovery/sshProfiles.js";
import { unreadableSecrets } from "../src/security/keys.js";
import { eventsFromChanges } from "../src/webhooks/events.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const ROUTER = "192.0.2.81";
const HOST_KEY = "SHA256:LabCfgHostKeyPlaceholder000000000000000000000";
const IOSXE = "Cisco IOS Software [Dublin], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a, RELEASE SOFTWARE (fc3)";

/** A running configuration whose secrets are placeholders; each option changes one kind of line. */
function config(change: { description?: string; community?: string; extraLines?: string[] } = {}): string {
  return [
    "Building configuration...",
    "",
    "hostname cfg-core1",
    "!",
    "enable secret 9 $9$LABSECRETenable",
    "username netops privilege 15 secret 9 $9$LABSECRETnetops",
    "!",
    "interface GigabitEthernet0/0/0",
    ` description ${change.description ?? "uplink"}`,
    ` ip address ${ROUTER} 255.255.255.0`,
    ...(change.extraLines ?? []),
    "!",
    "router bgp 64512",
    " neighbor 192.0.2.9 password 7 LABSECRETbgp",
    "!",
    `snmp-server community ${change.community ?? "LABSECRETcommunity"} RO`,
    "end",
    "",
  ].join("\r\n");
}

type Device = { output: () => string; refuse?: boolean; hostKey?: string };

/** An SSH seam that prints each device's configuration, and remembers every command it was asked. */
function sshFor(devices: Record<string, Device>, calls: { host: string; commands: string[]; knownHostKey: string; timeoutMs: number }[]): SshRunner {
  return {
    async run(host, _port, _credential, commands, knownHostKey, timeoutMs) {
      calls.push({ host, commands, knownHostKey, timeoutMs });
      const device = devices[host];
      if (!device) throw Object.assign(new Error(`connect ECONNREFUSED ${host}:22`), { code: "ECONNREFUSED" });
      const hostKey = device.hostKey ?? HOST_KEY;
      if (knownHostKey && knownHostKey !== hostKey) throw new HostKeyMismatchError();
      return { hostKey, outputs: Object.fromEntries(commands.map((command) => [command, device.refuse ? "% Invalid input detected at '^' marker." : device.output()])) };
    },
  };
}

async function setup(device: Device, options: { backups?: boolean } = {}) {
  const calls: Parameters<typeof sshFor>[1] = [];
  test = await makeTestApp({
    snmpFactory: fakeSnmpFactory({
      [ROUTER]: syntheticDevice({ sysName: "cfg-core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: IOSXE, community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip: ROUTER }] }),
    }),
    sshRunner: sshFor({ [ROUTER]: device }, calls),
  });
  const admin = await adminAgent(test);
  const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  const ssh = (await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "nerdpoll", secrets: { secret: "placeholder-ssh-1" } })).body.credential.id as number;
  const created = await admin.post("/api/networks").send({
    name: "Configs",
    targets: ROUTER,
    snmpTimeoutMs: 250,
    snmpCredentialIds: [snmp],
    sshCredentialIds: [ssh],
    configBackups: options.backups ?? true,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { admin, networkId: created.body.network.id as number, calls };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

async function scan(admin: Admin, networkId: number): Promise<string> {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  expect(run.body.run.status, run.body.log).toBe("completed");
  return run.body.log as string;
}

async function routerId(admin: Admin): Promise<number> {
  const items = (await admin.get("/api/devices?search=cfg-core1")).body.items as { id: number }[];
  expect(items).toHaveLength(1);
  return items[0]!.id;
}

describe("configuration backups (#134)", () => {
  it("backs a device up over SSH, keeps it encrypted, and serves it masked", async () => {
    const { admin, networkId, calls } = await setup({ output: () => config() });
    const log = await scan(admin, networkId);
    expect(log).toContain("backing up configurations over SSH");
    expect(log).toMatch(/configuration backed up as backup \d+ \(16 lines, 4 secrets masked\)/);
    // One read-only command, with the longer timeout, and the device's host key kept from that first connection.
    const asked = calls.filter((call) => call.commands.includes("show running-config"));
    expect(asked).toHaveLength(1);
    expect(asked[0]!.timeoutMs).toBe(60000);
    const id = await routerId(admin);
    expect((await admin.get(`/api/devices/${id}`)).body).toMatchObject({ configCount: 1, configBackups: true, device: { sshHostKey: HOST_KEY } });

    const list = await admin.get(`/api/devices/${id}/configs`);
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({ deviceId: id, command: "show running-config", lines: 16, masked: 4, added: null, removed: null }),
    ]);
    expect(JSON.stringify(list.body)).not.toContain("LABSECRET");
    const backupId = list.body.items[0].id as number;
    const one = await admin.get(`/api/devices/${id}/configs/${backupId}`);
    expect(one.status).toBe(200);
    expect(one.body.config.text).toContain("enable secret 9 <masked>");
    expect(one.body.config.text).toContain("snmp-server community <masked> RO");
    expect(one.body.config.text).toContain(" neighbor 192.0.2.9 password 7 <masked>");
    expect(one.body.config.text).toContain(" description uplink");
    // Line endings are the device's \r\n read as \n.
    expect(one.body.config.text).not.toContain("\r");
    expect(one.body.config.text).not.toContain("LABSECRET");

    // At rest: a SecretBox value bound to its row, which rotate-key and verify-backup read.
    const row = test!.ctx.db.get<{ text_enc: string; masked_hash: string }>("SELECT text_enc, masked_hash FROM config_backups WHERE id = ?", [backupId])!;
    expect(row.text_enc).toMatch(/^v1:/);
    expect(row.text_enc).not.toContain("LABSECRET");
    expect(row.masked_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(unreadableSecrets(test!.ctx.db, test!.ctx.box)).toEqual([]);
  });

  it("records another host key met only while backing up, once, until the stored one answers again (#254)", async () => {
    const device: Device = { output: () => config() };
    const { admin, networkId } = await setup(device);
    await scan(admin, networkId);
    const id = await routerId(admin);
    const state = async () => ({
      since: (await admin.get(`/api/devices/${id}`)).body.device.hostKeyChangedAt as string | null,
      changes: (await admin.get(`/api/changes?deviceId=${id}&kind=host_key_changed`)).body.total as number,
    });
    expect(await state()).toEqual({ since: null, changes: 0 });
    device.hostKey = "SHA256:placeholder-another-key";
    expect(await scan(admin, networkId)).toContain("configuration not backed up: The device presented a different SSH host key");
    await scan(admin, networkId);
    expect(await state()).toEqual({ since: expect.any(String), changes: 1 });
    delete device.hostKey;
    await scan(admin, networkId);
    expect(await state()).toEqual({ since: null, changes: 1 });
  });

  it("keeps a configuration only when its masked text changes, and records the change", async () => {
    let current = config();
    const { admin, networkId } = await setup({ output: () => current });
    await scan(admin, networkId);
    const id = await routerId(admin);
    const first = (await admin.get(`/api/devices/${id}/configs`)).body.items[0].id as number;

    // The same configuration again: nothing kept, nothing recorded.
    expect(await scan(admin, networkId)).toContain(`configuration unchanged since backup ${first}.`);
    expect((await admin.get(`/api/devices/${id}/configs`)).body.items).toHaveLength(1);

    // Only a secret changed: the masked text is the same, so it is the same backup. The secret never shows.
    current = config({ community: "LABSECRETrotated" });
    expect(await scan(admin, networkId)).toContain(`configuration unchanged since backup ${first}.`);

    // Only the time of the read changed (NX-OS and RouterOS print it): not a change either.
    current = `!Time: Thu Dec 24 01:02:03 2026\r\n# 2026-12-24 01:02:03 by RouterOS 7.16\r\n${config()}`;
    expect(await scan(admin, networkId)).toContain(`configuration unchanged since backup ${first}.`);

    // A real change: a description, and two lines added.
    current = config({ description: "uplink to isp-a.example.net", extraLines: [" ip ospf cost 10", " no shutdown"] });
    const log = await scan(admin, networkId);
    expect(log).toMatch(/configuration backed up as backup \d+ \(18 lines, 4 secrets masked, \+3 −1 lines since the last\)/);
    const items = (await admin.get(`/api/devices/${id}/configs`)).body.items as { id: number; added: number; removed: number }[];
    expect(items.map((item) => [item.added, item.removed])).toEqual([[3, 1], [null, null]]);
    const second = items[0]!.id;

    // The change history names both backups and never a line of either.
    const changes = await admin.get(`/api/changes?deviceId=${id}&kind=config_changed`);
    expect(changes.status).toBe(200);
    expect(changes.body.items).toEqual([
      expect.objectContaining({ kind: "config_changed", subject: "configuration", before: `backup ${first}`, after: `backup ${second} (+3 −1 lines)`, configBackups: { from: first, to: second } }),
    ]);
    expect(changes.body.items[0].text ?? "").not.toContain("isp-a");

    // The diff: masked, in hunks with context, numbered by line.
    const diff = await admin.get(`/api/devices/${id}/configs/diff?from=${first}&to=${second}`);
    expect(diff.status).toBe(200);
    expect(diff.body).toMatchObject({ added: 3, removed: 1, tooDifferent: false, from: { id: first }, to: { id: second } });
    const changed = diff.body.hunks.flatMap((hunk: { lines: { kind: string; text: string }[] }) => hunk.lines).filter((line: { kind: string }) => line.kind !== "same");
    expect(changed.map((line: { kind: string; text: string }) => `${line.kind} ${line.text}`)).toEqual([
      "removed  description uplink",
      "added  description uplink to isp-a.example.net",
      "added  ip ospf cost 10",
      "added  no shutdown",
    ]);
    expect(JSON.stringify(diff.body)).not.toContain("LABSECRET");
    expect((await admin.get(`/api/devices/${id}/configs/diff?from=${first}&to=999999`)).status).toBe(404);
    expect((await admin.get(`/api/devices/${id}/configs/diff?from=${first}`)).status).toBe(400);
  });

  it("serves the unmasked text to administrators only, audited, and keeps each device's backups its own", async () => {
    const { admin, networkId } = await setup({ output: () => config() });
    await scan(admin, networkId);
    const id = await routerId(admin);
    const backupId = (await admin.get(`/api/devices/${id}/configs`)).body.items[0].id as number;

    const download = await admin.get(`/api/devices/${id}/configs/${backupId}/download`);
    expect(download.status).toBe(200);
    expect(download.headers["content-type"]).toMatch(/^text\/plain/);
    expect(download.headers["content-disposition"]).toBe(`attachment; filename="nerdpoll-cfg-core1.example.com-config-${backupId}.txt"`);
    expect(download.headers["cache-control"]).toBe("no-store");
    expect(download.text).toContain("enable secret 9 $9$LABSECRETenable");
    expect(download.text).toContain("snmp-server community LABSECRETcommunity RO");
    const audit = (await admin.get("/api/audit")).body.items as { action: string; target: string; detail: string }[];
    expect(audit).toContainEqual(expect.objectContaining({ action: "config.download", target: "cfg-core1.example.com", detail: `backup ${backupId}, unmasked` }));
    // The audit entry holds no line of the configuration.
    expect(JSON.stringify(audit)).not.toContain("LABSECRET");

    // A viewer reads the masked backups and the diff, never the download.
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get(`/api/devices/${id}/configs`)).status).toBe(200);
    expect((await viewer.get(`/api/devices/${id}/configs/${backupId}`)).body.config.text).toContain("<masked>");
    expect((await viewer.get(`/api/devices/${id}/configs/${backupId}/download`)).status).toBe(403);

    // A backup is found only under its own device.
    const other = test!.ctx.db.run("INSERT INTO devices (sys_name, management_ip, first_seen_at, last_seen_at, last_polled_at, status) VALUES ('other.example.com', '192.0.2.99', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'up')").lastInsertRowid;
    expect((await admin.get(`/api/devices/${other}/configs/${backupId}`)).status).toBe(404);
    expect((await admin.get(`/api/devices/${other}/configs/${backupId}/download`)).status).toBe(404);
    expect((await admin.get(`/api/devices/${other}/configs`)).body.items).toEqual([]);
    expect((await admin.get("/api/devices/999999/configs")).status).toBe(404);
  });

  it("is off unless the network turns it on, and needs an SSH credential", async () => {
    const { admin, networkId, calls } = await setup({ output: () => config() }, { backups: false });
    const log = await scan(admin, networkId);
    expect(log).not.toContain("configuration");
    expect(calls.filter((call) => call.commands.includes("show running-config"))).toEqual([]);
    const id = await routerId(admin);
    expect((await admin.get(`/api/devices/${id}`)).body).toMatchObject({ configCount: 0, configBackups: false });

    const snmp = (await admin.get("/api/credentials")).body.items.find((item: { kind: string }) => item.kind === "snmp_v2c").id as number;
    const refused = await admin.post("/api/networks").send({ name: "No SSH", targets: "192.0.2.90", snmpCredentialIds: [snmp], configBackups: true });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("configBackups: Configurations are read over SSH. Choose an SSH credential, or turn configuration backups off.");
  });

  it("logs a refusal and keeps nothing, and keeps only the newest backups the setting allows", async () => {
    const device: Device = { output: () => config(), refuse: true };
    const { admin, networkId } = await setup(device);
    expect(await scan(admin, networkId)).toContain(
      "configuration not backed up with Lab SSH (show running-config): the device refused the command (% Invalid input detected at '^' marker.). The SSH user may need a higher privilege level.",
    );
    const id = await routerId(admin);
    expect((await admin.get(`/api/devices/${id}/configs`)).body.items).toEqual([]);

    device.refuse = false;
    expect((await admin.put("/api/settings").send({ configBackupsPerDevice: 2 })).body.settings.configBackupsPerDevice).toBe(2);
    for (const description of ["one", "two", "three"]) {
      device.output = () => config({ description });
      await scan(admin, networkId);
    }
    const items = (await admin.get(`/api/devices/${id}/configs`)).body.items as { id: number }[];
    expect(items).toHaveLength(2);
    const texts = await Promise.all(items.map(async (item) => (await admin.get(`/api/devices/${id}/configs/${item.id}`)).body.config.text as string));
    expect(texts[0]).toContain(" description three");
    expect(texts[1]).toContain(" description two");
    expect((await admin.put("/api/settings").send({ configBackupsPerDevice: 0 })).status).toBe(400);
  });

  it("says why output is not a configuration: nothing printed, cut off, or refused", () => {
    expect(configProblem("", MAX_OUTPUT)).toBe("the device printed nothing in time.");
    expect(configProblem(" \n\n", MAX_OUTPUT)).toBe("the device printed nothing in time.");
    expect(configProblem("x".repeat(64), 64)).toBe("it is 0 MB or larger, past what NerdPoll keeps.");
    expect(configProblem("show running-config\n          ^\n% Invalid input detected at '^' marker.\n", MAX_OUTPUT)).toContain("refused the command (show running-config)");
    expect(configProblem("error: syntax error, expecting <command>: configuration\n", MAX_OUTPUT)).toContain("refused the command (error: syntax error");
    expect(configProblem("Error: Unrecognized command found at '^' position.\n", MAX_OUTPUT)).toContain("refused");
    expect(configProblem("bad command name export (line 1 column 2)\n", MAX_OUTPUT)).toContain("refused");
    // A configuration that mentions such words further down is still a configuration.
    expect(configProblem("hostname a\n!\n!\n!\nbanner motd ^C Permission denied to strangers ^C\n", MAX_OUTPUT)).toBe("");
  });

  it("sends only read-only commands, and turns a change into a config.changed webhook event", () => {
    for (const profile of Object.values(PROFILES)) if (profile.config) expect(profile.config).toMatch(READ_ONLY);
    expect(PROFILES.generic.config).toBeNull();
    for (const command of ["/export", "/export file=x", "show; reload"]) expect(command).not.toMatch(READ_ONLY);
    const events = eventsFromChanges(
      [{ kind: "config_changed", deviceId: 4, otherDeviceId: null, deviceName: "cfg-core1.example.com", subject: "configuration", before: "backup 1", after: "backup 2 (+3 −1 lines)" }],
      () => ROUTER,
    );
    expect(events).toEqual([
      {
        event: "config.changed",
        text: "cfg-core1.example.com: configuration changed: backup 1 → backup 2 (+3 −1 lines)",
        device: { id: 4, name: "cfg-core1.example.com", address: ROUTER },
        subject: "configuration",
        before: "backup 1",
        after: "backup 2 (+3 −1 lines)",
      },
    ]);
  });
});
