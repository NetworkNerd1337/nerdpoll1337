import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createContext, type AppContext } from "../src/context.js";
import { openDataDatabase } from "../src/db/database.js";
import { OID } from "../src/discovery/collect.js";
import type { SnmpClient, SnmpClientFactory, SnmpValue, SnmpVarbind } from "../src/discovery/snmp.js";
import { SnmpTimeoutError } from "../src/discovery/snmp.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { SecretBox } from "../src/security/secretBox.js";
import { totp } from "../src/security/totp.js";

/** A placeholder admin password. Tests only. */
export const ADMIN_PASSWORD = "Placeholder-Root-Pass-1";
export const NEW_ADMIN_PASSWORD = "Placeholder-Root-Pass-2";

// --- fake SNMP agents -----------------------------------------------------------

/** Compare dotted OIDs numerically. */
export function compareOids(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const left = x[i];
    const right = y[i];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left !== right) return left - right;
  }
  return 0;
}

export type FakeAgent = { community: string; values: Map<string, SnmpValue> };

/** A synthetic device: system group, interfaces with IPv4, optional LLDP and CDP neighbors. */
export function syntheticDevice(spec: {
  sysName: string;
  sysObjectId: string;
  sysDescr: string;
  community?: string;
  interfaces: { ifIndex: number; name: string; ip?: string; mask?: string; mac?: string }[];
  lldp?: { localPort: number; remoteName: string; remotePort: string; remoteIp?: string }[];
  cdp?: { ifIndex: number; remoteName: string; remotePort: string; remoteIp?: string; platform?: string }[];
  model?: string;
  serial?: string;
}): FakeAgent {
  const values = new Map<string, SnmpValue>();
  values.set(OID.sysDescr, Buffer.from(spec.sysDescr));
  values.set(OID.sysObjectID, spec.sysObjectId);
  values.set(OID.sysUpTime, 123400);
  values.set(OID.sysContact, Buffer.from("noc@example.com"));
  values.set(OID.sysName, Buffer.from(spec.sysName));
  values.set(OID.sysLocation, Buffer.from("Lab"));
  values.set(OID.sysServices, 6);
  for (const item of spec.interfaces) {
    values.set(`${OID.ifDescr}.${item.ifIndex}`, Buffer.from(item.name));
    values.set(`${OID.ifType}.${item.ifIndex}`, 6);
    values.set(`${OID.ifMtu}.${item.ifIndex}`, 1500);
    values.set(`${OID.ifSpeed}.${item.ifIndex}`, 1_000_000_000);
    values.set(`${OID.ifHighSpeed}.${item.ifIndex}`, 1000);
    values.set(`${OID.ifPhysAddress}.${item.ifIndex}`, Buffer.from((item.mac ?? "02:00:00:00:00:01").split(":").map((part) => Number.parseInt(part, 16))));
    values.set(`${OID.ifAdminStatus}.${item.ifIndex}`, 1);
    values.set(`${OID.ifOperStatus}.${item.ifIndex}`, 1);
    values.set(`${OID.ifName}.${item.ifIndex}`, Buffer.from(item.name));
    values.set(`${OID.ifAlias}.${item.ifIndex}`, Buffer.from(""));
    if (item.ip) {
      values.set(`${OID.ipAdEntIfIndex}.${item.ip}`, item.ifIndex);
      values.set(`${OID.ipAdEntNetMask}.${item.ip}`, Buffer.from((item.mask ?? "255.255.255.0").split(".").map(Number)));
    }
  }
  (spec.lldp ?? []).forEach((neighbor, i) => {
    const key = `0.${neighbor.localPort}.${i + 1}`;
    values.set(`${OID.lldpRemChassisIdSubtype}.${key}`, 4);
    values.set(`${OID.lldpRemChassisId}.${key}`, Buffer.from([2, 0, 0, 0, 0, i + 10]));
    values.set(`${OID.lldpRemPortIdSubtype}.${key}`, 5);
    values.set(`${OID.lldpRemPortId}.${key}`, Buffer.from(neighbor.remotePort));
    values.set(`${OID.lldpRemPortDesc}.${key}`, Buffer.from(neighbor.remotePort));
    values.set(`${OID.lldpRemSysName}.${key}`, Buffer.from(neighbor.remoteName));
    values.set(`${OID.lldpRemSysDesc}.${key}`, Buffer.from("Synthetic switch"));
    values.set(`${OID.lldpRemSysCapEnabled}.${key}`, Buffer.from([0x28, 0x00]));
    if (neighbor.remoteIp) values.set(`${OID.lldpRemManAddrIfSubtype}.${key}.1.4.${neighbor.remoteIp}`, 2);
    values.set(`${OID.lldpLocPortId}.${neighbor.localPort}`, Buffer.from(spec.interfaces.find((item) => item.ifIndex === neighbor.localPort)?.name ?? ""));
  });
  (spec.cdp ?? []).forEach((neighbor, i) => {
    const key = `${neighbor.ifIndex}.${i + 1}`;
    values.set(`${OID.cdpCacheDeviceId}.${key}`, Buffer.from(neighbor.remoteName));
    values.set(`${OID.cdpCacheDevicePort}.${key}`, Buffer.from(neighbor.remotePort));
    values.set(`${OID.cdpCachePlatform}.${key}`, Buffer.from(neighbor.platform ?? "cisco C9300-48P"));
    values.set(`${OID.cdpCacheCapabilities}.${key}`, Buffer.from([0, 0, 0, 0x28]));
    if (neighbor.remoteIp) {
      values.set(`${OID.cdpCacheAddressType}.${key}`, 1);
      values.set(`${OID.cdpCacheAddress}.${key}`, Buffer.from(neighbor.remoteIp.split(".").map(Number)));
    }
  });
  if (spec.model) {
    values.set(`${OID.entPhysicalClass}.1`, 3);
    values.set(`${OID.entPhysicalModelName}.1`, Buffer.from(spec.model));
    values.set(`${OID.entPhysicalSerialNum}.1`, Buffer.from(spec.serial ?? ""));
  }
  return { community: spec.community ?? "placeholder-community", values };
}

/** A client over a fake agent. Hosts with no agent, or a wrong community, time out. */
export function fakeSnmpFactory(agents: Record<string, FakeAgent>, calls: string[] = []): SnmpClientFactory {
  return (host, credential) => {
    calls.push(host);
    const agent = agents[host];
    const allowed = agent && (credential.kind === "snmp_v3" || credential.community === agent.community);
    const sorted = agent ? [...agent.values.keys()].sort(compareOids) : [];
    const client: SnmpClient = {
      async get(oids) {
        if (!allowed) throw new SnmpTimeoutError();
        return oids.map((oid) => agent.values.get(oid) ?? null);
      },
      async walk(oid, maxRows = 5000) {
        if (!allowed) throw new SnmpTimeoutError();
        const rows: SnmpVarbind[] = [];
        for (const key of sorted) {
          if (key.startsWith(`${oid}.`)) rows.push({ oid: key, value: agent.values.get(key) ?? null });
          if (rows.length >= maxRows) break;
        }
        return rows;
      },
      close() {},
    };
    return client;
  };
}

export const noSsh: SshRunner = {
  async run() {
    throw new Error("SSH is not used in this test.");
  },
};

// --- app harness ---------------------------------------------------------------------

export type TestApp = {
  ctx: AppContext;
  app: ReturnType<typeof createApp>;
  dataDir: string;
  /** The built-in admin's unused recovery codes, once adminAgent has set up its two-factor sign-in. */
  adminRecoveryCodes: string[];
  close: () => Promise<void>;
};

export async function makeTestApp(seams: { snmpFactory?: SnmpClientFactory; sshRunner?: SshRunner } = {}): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), "nerdpoll-test-"));
  const config = loadConfig({ NERDPOLL_DATA_DIR: dataDir, NERDPOLL_ADMIN_PASSWORD: ADMIN_PASSWORD, NERDPOLL_SCHEDULER: "off" }, "0.0.0-test");
  config.clientDist = join(dataDir, "no-client");
  const box = new SecretBox(Buffer.alloc(32, 7));
  const db = openDataDatabase(dataDir);
  const ctx = createContext(config, db, box, { snmpFactory: seams.snmpFactory ?? fakeSnmpFactory({}), sshRunner: seams.sshRunner ?? noSsh });
  await ctx.users.ensureBuiltinAdmin(dataDir, ADMIN_PASSWORD);
  const app = createApp(ctx);
  return {
    ctx,
    app,
    dataDir,
    adminRecoveryCodes: [],
    async close() {
      await ctx.discovery.stop();
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Sign in and return a cookie-keeping agent. */
export async function signIn(app: TestApp["app"], username: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/login").send({ username, password });
  if (res.status !== 200) throw new Error(`sign-in failed: ${res.status} ${JSON.stringify(res.body)}`);
  return agent;
}

/**
 * Sign in as the built-in admin and complete the first sign-in: the forced
 * password change, then the required two-factor setup. The recovery codes are
 * kept on `test` for signInAdmin.
 */
export async function adminAgent(test: TestApp) {
  const agent = await signIn(test.app, "admin", ADMIN_PASSWORD);
  const res = await agent.post("/api/profile/password").send({ currentPassword: ADMIN_PASSWORD, newPassword: NEW_ADMIN_PASSWORD });
  if (res.status !== 200) throw new Error(`password change failed: ${res.status} ${JSON.stringify(res.body)}`);
  const setup = await agent.post("/api/profile/mfa/setup").send({ password: NEW_ADMIN_PASSWORD });
  if (setup.status !== 200) throw new Error(`MFA setup failed: ${setup.status} ${JSON.stringify(setup.body)}`);
  // The previous step's code, so later sign-ins in this test cannot collide with it.
  const enable = await agent.post("/api/profile/mfa/enable").send({ code: totp(setup.body.secret as string, Date.now() - 30_000) });
  if (enable.status !== 200) throw new Error(`MFA enable failed: ${enable.status} ${JSON.stringify(enable.body)}`);
  test.adminRecoveryCodes = [...(enable.body.recoveryCodes as string[])];
  return agent;
}

/** Sign in again as the built-in admin set up by adminAgent, spending one recovery code. */
export async function signInAdmin(test: TestApp, password = NEW_ADMIN_PASSWORD) {
  const agent = request.agent(test.app);
  const login = await agent.post("/api/auth/login").send({ username: "admin", password });
  if (login.status !== 200 || !login.body.mfaRequired) throw new Error(`admin sign-in failed: ${login.status} ${JSON.stringify(login.body)}`);
  const code = test.adminRecoveryCodes.shift() ?? "";
  const mfa = await agent.post("/api/auth/mfa").send({ code });
  if (mfa.status !== 200) throw new Error(`admin second factor failed: ${mfa.status} ${JSON.stringify(mfa.body)}`);
  return agent;
}

/** Create a non-admin user with a known password and sign them in. */
export async function userAgent(test: TestApp, admin: Awaited<ReturnType<typeof adminAgent>>, username = "viewer") {
  const password = "Placeholder-User-Pass-1";
  const res = await admin.post("/api/users").send({ username, role: "user", password, mustChangePassword: false, email: `${username}@example.com` });
  if (res.status !== 201) throw new Error(`create user failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent: await signIn(test.app, username, password), id: res.body.user.id as number, password };
}
