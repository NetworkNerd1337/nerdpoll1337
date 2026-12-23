import { afterEach, describe, expect, it } from "vitest";
import { OID } from "../src/discovery/collect.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

/**
 * A device that answers SNMP, then stops answering partway through a table
 * (#107): what NerdPoll stored before stands, and no change is recorded.
 */

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

function switchWith(ports: number): FakeAgent {
  return syntheticDevice({
    sysName: "busy-core.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.2494",
    sysDescr: "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4, RELEASE SOFTWARE (fc5)",
    serial: "PLACEHOLDER-BUSY",
    interfaces: Array.from({ length: ports }, (_, index) => ({
      ifIndex: index + 1,
      name: `GigabitEthernet1/0/${index + 1}`,
      ...(index === 0 ? { ip: "192.0.2.10" } : {}),
    })),
    lldp: [{ localPort: 2, remoteName: "access9.example.com", remotePort: "Ethernet1", remoteIp: "192.0.2.11" }],
  });
}

async function setup(agents: Record<string, FakeAgent>) {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: agents["192.0.2.10"]!.community } });
  const created = await admin.post("/api/networks").send({ name: "Busy", targets: "192.0.2.10", snmpCredentialIds: [credential.body.credential.id], snmpTimeoutMs: 250 });
  expect(created.status).toBe(201);
  const networkId = created.body.network.id as number;
  const scan = async () => {
    const started = await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    return (await admin.get(`/api/scans/${started.body.run.id}`)).body as { run: { status: string; devicesFound: number; changeCount: number | null }; log: string };
  };
  const device = async () => {
    const list = await admin.get("/api/devices");
    expect(list.body.items).toHaveLength(1);
    return (await admin.get(`/api/devices/${list.body.items[0].id}`)).body as { device: { status: string }; interfaces: unknown[]; neighbors: unknown[] };
  };
  return { admin, scan, device };
}

describe("a device that stops answering partway through a table (#107)", () => {
  it("keeps what was stored, records no change, and is not marked unreachable", async () => {
    const agent = switchWith(48);
    const { scan, device } = await setup({ "192.0.2.10": agent });
    expect((await scan()).run).toMatchObject({ status: "completed", devicesFound: 1 });
    expect((await device()).interfaces).toHaveLength(48);

    // The next scan: the agent goes quiet after 20 rows of ifDescr.
    agent.quietAfter = { oid: OID.ifDescr, rows: 20 };
    const second = await scan();
    expect(second.run).toMatchObject({ status: "completed", devicesFound: 1, changeCount: 0 });
    expect(second.log).toMatch(/busy-core\.example\.com answered SNMP, then stopped answering while NerdPoll read ifDescr\. Kept what NerdPoll stored before/);
    const kept = await device();
    expect(kept.interfaces).toHaveLength(48);
    expect(kept.neighbors).toHaveLength(1);
    expect(kept.device.status).toBe("up");

    // Answering again: read in full, still no change.
    delete agent.quietAfter;
    const third = await scan();
    expect(third.run.changeCount).toBe(0);
    expect((await device()).interfaces).toHaveLength(48);
  });

  it("keeps what was stored when the device goes quiet on a table's first request", async () => {
    const agent = switchWith(8);
    const { scan, device } = await setup({ "192.0.2.10": agent });
    await scan();
    agent.quietAfter = { oid: OID.ifDescr, rows: 0 };
    const second = await scan();
    expect(second.run.changeCount).toBe(0);
    expect(second.log).toMatch(/stopped answering while NerdPoll read ifDescr/);
    expect((await device()).interfaces).toHaveLength(8);
  });

  it("reads a table the agent does not answer for as empty, while it still answers the rest", async () => {
    // An agent that drops requests for a table it lacks is not a device gone quiet: the rest of the poll is stored.
    const agent = switchWith(4);
    agent.silentTables = [OID.cdpCacheDeviceId];
    const { scan, device } = await setup({ "192.0.2.10": agent });
    const first = await scan();
    expect(first.log).not.toMatch(/stopped answering/);
    const stored = await device();
    expect(stored.interfaces).toHaveLength(4);
    expect(stored.neighbors).toHaveLength(1);
  });

  it("stores what was read of a device seen for the first time, and says it is incomplete", async () => {
    const agent = switchWith(48);
    agent.quietAfter = { oid: OID.ifDescr, rows: 20 };
    const { scan, device } = await setup({ "192.0.2.10": agent });
    const first = await scan();
    expect(first.run.devicesFound).toBe(1);
    expect(first.log).toMatch(/192\.0\.2\.10: answered SNMP, then stopped answering while NerdPoll read ifDescr\. Stored what was read/);
    expect((await device()).interfaces.length).toBeGreaterThan(0);
  });
});
