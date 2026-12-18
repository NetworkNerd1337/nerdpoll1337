// The acceptance lab: the real NerdPoll app with synthetic devices behind the
// SNMP seam. Nothing is sent on the network: every SNMP request is answered
// in memory, and SSH is off. Used to walk docs/acceptance.md in a browser.
//
//   npm run build --prefix client
//   npm run lab --prefix server
//
// Open http://127.0.0.1:8795 and sign in as admin with Placeholder-Lab-Pass-1.
// Data lives in a temporary folder that is removed on exit, unless LAB_DATA
// names a folder to keep. LAB_PORT changes the port.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { openDataDatabase } from "../src/db/database.js";
import { startScheduler } from "../src/scheduler.js";
import { SnmpTimeoutError, type SnmpClientFactory } from "../src/discovery/snmp.js";
import { SecretBox } from "../src/security/secretBox.js";
import { fakeSnmpFactory, noSsh, syntheticDevice, type FakeAgent } from "./helpers.js";

/** The lab's SNMPv2c community. Any SNMPv3 user and passphrases also answer. */
export const LAB_COMMUNITY = "placeholder-lab";
/** The built-in admin's first password in the lab. A placeholder, like every test password. */
export const LAB_ADMIN_PASSWORD = "Placeholder-Lab-Pass-1";

type Spec = Parameters<typeof syntheticDevice>[0];
const agents: Record<string, FakeAgent> = {};
const add = (ip: string, spec: Omit<Spec, "community">) => (agents[ip] = syntheticDevice({ ...spec, community: LAB_COMMUNITY }));
const IOSXE = (version: string) => `Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), IOS-XE Software, Version ${version}`;
const EOS = "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8";

// HQ: a core, two distribution switches, two access switches, and a firewall.
add("192.0.2.1", {
  sysName: "core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: IOSXE("17.9.4a"), model: "C9500-48Y4C", serial: "LAB0000A001",
  interfaces: [
    { ifIndex: 1, name: "TenGigabitEthernet1/0/1" },
    { ifIndex: 2, name: "TenGigabitEthernet1/0/2" },
    { ifIndex: 3, name: "TenGigabitEthernet1/0/3" },
    { ifIndex: 10, name: "Vlan10", ip: "192.0.2.1" },
  ],
  lldp: [
    { localPort: 1, remoteName: "dist1.example.com", remotePort: "Ethernet49/1", remoteIp: "192.0.2.11" },
    { localPort: 2, remoteName: "dist2.example.com", remotePort: "Ethernet49/1", remoteIp: "192.0.2.12" },
  ],
  // Outside the HQ targets and outside a default crawl scope.
  cdp: [{ ifIndex: 3, remoteName: "isp-edge.example.net", remotePort: "GigabitEthernet0/0/0", remoteIp: "203.0.113.1", platform: "cisco ASR1001-X" }],
});
for (const n of [1, 2]) {
  add(`192.0.2.1${n}`, {
    sysName: `dist${n}.example.com`, sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: EOS, model: "DCS-7050SX3-48YC8", serial: `LAB0000B00${n}`,
    interfaces: [
      { ifIndex: 49001, name: "Ethernet49/1" },
      { ifIndex: 1, name: "Ethernet1" },
      { ifIndex: 999001, name: "Management1", ip: `192.0.2.1${n}` },
    ],
    lldp: [
      { localPort: 49001, remoteName: "core1.example.com", remotePort: `TenGigabitEthernet1/0/${n}`, remoteIp: "192.0.2.1" },
      { localPort: 1, remoteName: `access${n}.example.com`, remotePort: "GigabitEthernet1/1/1", remoteIp: `192.0.2.2${n}` },
    ],
  });
  add(`192.0.2.2${n}`, {
    sysName: `access${n}.example.com`, sysObjectId: "1.3.6.1.4.1.9.1.2588", sysDescr: IOSXE("17.6.5"), model: "C9300-48P", serial: `LAB0000C00${n}`,
    interfaces: [
      { ifIndex: 1, name: "GigabitEthernet1/1/1" },
      { ifIndex: 100, name: "Vlan100", ip: `192.0.2.2${n}` },
    ],
    lldp: [{ localPort: 1, remoteName: `dist${n}.example.com`, remotePort: "Ethernet1", remoteIp: `192.0.2.1${n}` }],
  });
}
add("192.0.2.254", {
  sysName: "fw1.example.com", sysObjectId: "1.3.6.1.4.1.12356.101.1.1004", sysDescr: "FortiGate-100F v7.2.8,build1639,240313 (GA.M)", model: "FG-100F", serial: "LAB0000D001",
  interfaces: [
    { ifIndex: 1, name: "port1", ip: "192.0.2.254" },
    { ifIndex: 2, name: "wan1", ip: "203.0.113.2", mask: "255.255.255.252" },
  ],
});

// Branch: a router, a switch, and an access point that stops answering.
add("198.51.100.1", {
  sysName: "br-rtr1.example.com", sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.135", sysDescr: "Juniper Networks, Inc. srx345 internet router, kernel JUNOS 22.4R2-S2", model: "SRX345", serial: "LAB0000E001",
  interfaces: [{ ifIndex: 502, name: "ge-0/0/1", ip: "198.51.100.1" }],
  lldp: [{ localPort: 502, remoteName: "br-sw1.example.com", remotePort: "ge-0/0/47", remoteIp: "198.51.100.2" }],
});
add("198.51.100.2", {
  sysName: "br-sw1.example.com", sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29", sysDescr: "Juniper Networks, Inc. ex4300-48p Ethernet Switch, kernel JUNOS 21.4R3-S5", model: "EX4300-48P", serial: "LAB0000E002",
  interfaces: [
    { ifIndex: 547, name: "ge-0/0/47" },
    { ifIndex: 600, name: "irb.0", ip: "198.51.100.2" },
  ],
  lldp: [{ localPort: 547, remoteName: "br-rtr1.example.com", remotePort: "ge-0/0/1", remoteIp: "198.51.100.1" }],
});
const FLAKY = "198.51.100.20";
add(FLAKY, {
  sysName: "br-ap1.example.com", sysObjectId: "1.3.6.1.4.1.14823.1.2.111", sysDescr: "ArubaOS (MODEL: 535), Version 8.10.0.6", model: "AP-535", serial: "LAB0000E003",
  interfaces: [{ ifIndex: 1, name: "bond0", ip: FLAKY }],
});

// Timing like a real network: a device answers each request after a short
// delay, and an address with no device, or a wrong community, is silent for
// the network's SNMP timeout. A /24 with the defaults takes about 15 seconds,
// long enough to watch a scan and cancel it.
// br-ap1 answers for 5 seconds after it is first polled, then goes silent, so a
// second scan of the branch marks it unreachable.
const inner = fakeSnmpFactory(agents);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
let flakyTimer: NodeJS.Timeout | undefined;
const snmpFactory: SnmpClientFactory = (host, credential, options) => {
  if (host === FLAKY && !flakyTimer && agents[FLAKY]) {
    flakyTimer = setTimeout(() => {
      delete agents[FLAKY];
      console.log(`lab: ${FLAKY} (br-ap1) stopped answering.`);
    }, 5000);
  }
  const agent = agents[host];
  const answers = agent !== undefined && (credential.kind === "snmp_v3" || credential.community === agent.community);
  const client = inner(host, credential, options);
  const wait = async () => {
    if (!answers) {
      await sleep(options.timeoutMs);
      throw new SnmpTimeoutError();
    }
    await sleep(15);
  };
  return {
    get: async (oids) => (await wait(), client.get(oids)),
    walk: async (oid, maxRows) => (await wait(), client.walk(oid, maxRows)),
    close: () => client.close(),
  };
};

const keep = process.env.LAB_DATA;
const dataDir = keep ? resolve(keep) : mkdtempSync(join(tmpdir(), "nerdpoll-lab-"));
mkdirSync(dataDir, { recursive: true });
const port = Number(process.env.LAB_PORT ?? 8795);
const config = loadConfig({ NERDPOLL_DATA_DIR: dataDir, NERDPOLL_ADMIN_PASSWORD: LAB_ADMIN_PASSWORD, }, "0.0.0-lab");
const db = openDataDatabase(dataDir);
const ctx = createContext(config, db, new SecretBox(Buffer.alloc(32, 11)), { snmpFactory, sshRunner: noSsh });
await ctx.users.ensureBuiltinAdmin(dataDir, LAB_ADMIN_PASSWORD);
const stopScheduler = startScheduler(ctx);
const server = createApp(ctx).listen(port, "127.0.0.1", () => {
  console.log(`NerdPoll lab on http://127.0.0.1:${port} (synthetic devices only; nothing is sent on the network).`);
  console.log(`Sign in as admin. The first password is in server/test/lab.ts and docs/acceptance.md.`);
  console.log(`SNMP targets: 192.0.2.0/24 (HQ) and 198.51.100.0/28 plus 198.51.100.20 (branch). Community: see docs/acceptance.md.`);
});
server.on("error", (error) => {
  console.error(`The lab cannot listen on 127.0.0.1:${port}: ${(error as NodeJS.ErrnoException).code ?? "error"}. Set LAB_PORT.`);
  process.exit(1);
});

function stop() {
  stopScheduler();
  server.close();
  void ctx.discovery.stop().finally(() => {
    db.close();
    if (!keep) rmSync(dataDir, { recursive: true, force: true });
    process.exit(0);
  });
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
