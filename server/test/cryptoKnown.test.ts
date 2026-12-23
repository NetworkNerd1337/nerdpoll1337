// What NerdPoll already knows about crypto from discovery (#89): here, the IKE
// version a cloud provider reports for each VPN tunnel, read from the fake GCP
// project (fakeGcp.ts). Nothing is sent anywhere; no crypto scan runs.
import { afterEach, describe, expect, it } from "vitest";
import { fakeAwsFactory, labAwsAccount } from "./fakeAws.js";
import { fakeGcpFactory, gcpKeyFile, LAB_GCP_LOCKED_PROJECT, LAB_GCP_PROJECT, labGcpAccount, placeholderKeyPair } from "./fakeGcp.js";
import { adminAgent, makeTestApp, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

describe("known crypto from discovery", () => {
  it("lists each cloud VPN tunnel's IKE version, and marks IKEv1", async () => {
    const key = placeholderKeyPair();
    test = await makeTestApp({ gcpApi: fakeGcpFactory([{ ...labGcpAccount(), publicKey: key.publicKey }], []), awsApi: fakeAwsFactory([labAwsAccount()]) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ kind: "gcp", name: "Lab GCP", secrets: { secret: gcpKeyFile(key.privateKey) } });
    const network = await admin.post("/api/networks").send({ name: "GCP", kind: "gcp", cloudCredentialId: credential.body.credential.id, cloudScope: `${LAB_GCP_PROJECT}\n${LAB_GCP_LOCKED_PROJECT}` });
    const networkId = network.body.network.id as number;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test.ctx.discovery.idle();

    const { agent: viewer } = await userAgent(test, admin);
    const known = (await viewer.get(`/api/crypto/known?networkId=${networkId}&kind=ipsec`)).body;
    expect(known.items.map((item: { subject: string; detail: string; tone: string }) => `${item.subject}: ${item.detail} (${item.tone})`).sort()).toEqual([
      "IPsec tunnel classic-tunnel: IKEv1, as the cloud provider reports it (warn)",
      "IPsec tunnel tunnel-0: IKEv2, as the cloud provider reports it (ok)",
      "IPsec tunnel tunnel-1: IKEv2, as the cloud provider reports it (ok)",
    ]);
    const classic = known.items.find((item: { subject: string }) => item.subject.endsWith("classic-tunnel"));
    expect(classic).toMatchObject({ kind: "ipsec", networkName: "GCP", advice: "IKEv1 is past its time. Move the tunnel to IKEv2." });
    expect(classic.device.name).toBeTruthy();
    // Cloud resources answer no SNMP and have no pinned SSH key.
    expect((await viewer.get(`/api/crypto/known?networkId=${networkId}`)).body.total).toBe(3);
    expect((await viewer.get(`/api/crypto/known?deviceId=${classic.device.id}`)).body.items).toHaveLength(1);
    // Paged by the server (#108): a page past the last is empty, and total still counts every row.
    expect((await viewer.get(`/api/crypto/known?networkId=${networkId}&pageSize=5`)).body).toMatchObject({ total: 3, page: 1, pageSize: 5 });
    const past = (await viewer.get(`/api/crypto/known?networkId=${networkId}&page=2&pageSize=5`)).body;
    expect(past).toMatchObject({ total: 3, page: 2, items: [] });
    expect((await viewer.get(`/api/crypto/known?networkId=${networkId}&pageSize=999`)).status).toBe(400);
  });
});
