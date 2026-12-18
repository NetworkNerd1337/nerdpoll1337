import { createSocket } from "node:dgram";
import snmp from "net-snmp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectSystem } from "../src/discovery/collect.js";
import { createCipheriv } from "node:crypto";
import { DES_UNAVAILABLE, netSnmpFactory, SnmpTimeoutError } from "../src/discovery/snmp.js";

/**
 * The real net-snmp client against net-snmp's own agent on the loopback
 * interface. Nothing leaves this machine.
 */

type Agent = { close(): void; getMib(): { registerProvider(p: unknown): void; setScalarValue(name: string, value: unknown): void } };

const COMMUNITY = "placeholder-loopback";
let agent: Agent;
let port = 0;

async function freeUdpPort(): Promise<number> {
  const socket = createSocket("udp4");
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  const value = socket.address().port;
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return value;
}

beforeAll(async () => {
  port = await freeUdpPort();
  const lib = snmp as unknown as {
    createAgent(options: unknown, callback: (error: unknown) => void): Agent & { getAuthorizer(): { addCommunity(c: string): void } };
    MibProviderType: { Scalar: number };
    ObjectType: Record<string, number>;
    MaxAccess: Record<string, number>;
  };
  const created = lib.createAgent({ port, address: "127.0.0.1", disableAuthorization: false }, () => undefined);
  created.getAuthorizer().addCommunity(COMMUNITY);
  const mib = created.getMib();
  const scalars: [string, string, number, unknown][] = [
    ["sysDescr", "1.3.6.1.2.1.1.1", lib.ObjectType.OctetString!, "Linux loopback 6.1.0 #1 SMP"],
    ["sysObjectID", "1.3.6.1.2.1.1.2", lib.ObjectType.OID!, "1.3.6.1.4.1.8072.3.2.10"],
    ["sysUpTime", "1.3.6.1.2.1.1.3", lib.ObjectType.TimeTicks!, 4200],
    ["sysName", "1.3.6.1.2.1.1.5", lib.ObjectType.OctetString!, "loopback.example.com"],
  ];
  // 45 objects under the experimental arc, so one walk needs several GETBULK pages.
  for (let index = 1; index <= 45; index += 1) {
    scalars.push([`expRow${index}`, `1.3.6.1.3.4242.${index}`, lib.ObjectType.Integer!, index]);
  }
  for (const [name, oid, type, value] of scalars) {
    mib.registerProvider({ name, type: lib.MibProviderType.Scalar, oid, scalarType: type, maxAccess: lib.MaxAccess["read-only"] });
    mib.setScalarValue(name, value);
  }
  agent = created;
});

afterAll(() => {
  agent?.close();
});

describe("net-snmp client on loopback", () => {
  it("reads the system group with SNMPv2c", async () => {
    const client = netSnmpFactory("127.0.0.1", { kind: "snmp_v2c", id: 1, name: "loop", community: COMMUNITY }, { port, timeoutMs: 1000, retries: 0 });
    try {
      const system = await collectSystem(client);
      expect(system).toMatchObject({ sysName: "loopback.example.com", sysObjectId: "1.3.6.1.4.1.8072.3.2.10", uptimeSeconds: 42 });
      expect(system.sysDescr).toMatch(/^Linux loopback/);
      const rows = await client.walk("1.3.6.1.2.1.1");
      expect(rows.length).toBeGreaterThanOrEqual(4);
    } finally {
      client.close();
    }
  });

  it("walks across several GETBULK pages in order", async () => {
    const client = netSnmpFactory("127.0.0.1", { kind: "snmp_v2c", id: 1, name: "loop", community: COMMUNITY }, { port, timeoutMs: 1000, retries: 0 });
    try {
      const rows = await client.walk("1.3.6.1.3.4242");
      expect(rows.map((row) => row.value)).toEqual(Array.from({ length: 45 }, (_, index) => index + 1));
      expect(await client.walk("1.3.6.1.3.4242", 7)).toHaveLength(7);
    } finally {
      client.close();
    }
  });

  it("ends a walk past the agent's last object instead of hanging", async () => {
    // net-snmp's agent answers a GETBULK past its last object with a malformed
    // varbind. net-snmp's own subtree() never calls back on that reply.
    const client = netSnmpFactory("127.0.0.1", { kind: "snmp_v2c", id: 1, name: "loop", community: COMMUNITY }, { port, timeoutMs: 1000, retries: 0 });
    try {
      const started = Date.now();
      expect(await client.walk("1.3.6.1.4.1.9.9.23")).toEqual([]);
      expect(await client.walk("1.3.6.1.2.1.2.2")).toEqual([]);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      client.close();
    }
  });

  it("explains DES when this Node.js build cannot use it", async (context) => {
    try {
      createCipheriv("des-cbc", Buffer.alloc(8), Buffer.alloc(8));
      context.skip(); // The legacy provider is loaded, so DES works here.
    } catch {
      // Expected on Node 17+ without --openssl-legacy-provider.
    }
    const client = netSnmpFactory(
      "127.0.0.1",
      {
        kind: "snmp_v3",
        id: 3,
        name: "des",
        username: "placeholder-user",
        level: "authPriv",
        authProtocol: "sha",
        authKey: "placeholder-auth-key",
        privProtocol: "des",
        privKey: "placeholder-priv-key",
        context: "",
      },
      { port, timeoutMs: 500, retries: 0 },
    );
    try {
      await expect(client.get(["1.3.6.1.2.1.1.5.0"])).rejects.toThrow(DES_UNAVAILABLE);
    } finally {
      client.close();
    }
  });

  it("times out with a wrong community", async () => {
    const client = netSnmpFactory("127.0.0.1", { kind: "snmp_v2c", id: 2, name: "wrong", community: "placeholder-wrong" }, { port, timeoutMs: 300, retries: 0 });
    try {
      await expect(collectSystem(client)).rejects.toBeInstanceOf(SnmpTimeoutError);
    } finally {
      client.close();
    }
  });
});
