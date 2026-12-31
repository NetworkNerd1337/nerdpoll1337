// Host keys behind a key exchange NerdPoll's SSH client does not have (#333),
// on 127.0.0.1: OpenSSH's sntrup761x25519 and the ML-KEM hybrids, against a
// server of bytes that checks the client's half, and against ssh2's own server.
import type { AddressInfo, Server } from "node:net";
import ssh2 from "ssh2";
import { afterEach, describe, expect, it } from "vitest";
import { redirectCryptoProbe } from "../src/crypto/probe.js";
import { inventorySsh } from "../src/crypto/ssh.js";
import { hybridKex, netSshHybridHostKey, readSshPackets, sshPacket } from "../src/crypto/sshHybrid.js";
import { ed25519HostKey, publicHostKey } from "./cryptoLab.js";
import { HYBRID_SIZES, sshHybridServer, type SshHybridSpec } from "./sshHybridLab.js";

const servers: { close: (done: () => void) => void }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function listen(server: Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

const key = publicHostKey(ed25519HostKey());

async function read(spec: Partial<SshHybridSpec>) {
  const server = sshHybridServer({ kex: ["sntrup761x25519-sha512"], keys: { "ssh-ed25519": key }, ...spec });
  const port = await listen(server);
  const found = await inventorySsh(redirectCryptoProbe({ "192.0.2.1": { 22: port } }), "192.0.2.1", 22, { timeoutMs: 1000, take: async () => true });
  return { found, seen: server.seen };
}

describe("SSH host keys behind post-quantum-only key exchange", () => {
  it("reads the key with each hybrid, sends public keys of the right size, and never goes past the server's first answer", async () => {
    for (const kex of ["sntrup761x25519-sha512", "sntrup761x25519-sha512@openssh.com", "mlkem768nistp256-sha256", "mlkem1024nistp384-sha384"]) {
      const { found, seen } = await read({ kex: [kex, "kex-strict-s-v00@openssh.com"] });
      expect(found, kex).toMatchObject({ ssh: true, hostKeyNotes: [], hostKeys: [{ type: "ssh-ed25519", algorithm: "ssh-ed25519" }] });
      // The opening, the client that has none of these, and the one by hand.
      expect(found.connections).toBe(3);
      expect(seen.inits).toEqual([{ kex, size: HYBRID_SIZES[kex] }]);
      expect(seen.after).toBe(0);
    }
  });

  it("reads every type a server offers, and tries the client that failed only once", async () => {
    const other = Buffer.concat([key.subarray(0, 19), Buffer.alloc(32, 1)]);
    const { found, seen } = await read({ keys: { "ssh-ed25519": key, "ecdsa-sha2-nistp256": other } });
    expect(found.hostKeys.map((item) => item.algorithm)).toEqual(["ssh-ed25519", "ecdsa-sha2-nistp256"]);
    expect(found.connections).toBe(4);
    expect(seen.inits).toHaveLength(2);
  });

  it("says why when it has no key exchange for the server, or the server refuses or answers nonsense", async () => {
    const note = async (spec: Partial<SshHybridSpec>) => (await read(spec)).found.hostKeyNotes;
    expect(await note({ kex: ["mlkem1024x448-sha512"] })).toEqual([{ family: "ssh-ed25519", detail: "No key exchange in common with NerdPoll's SSH client" }]);
    expect(await note({ answer: "disconnect" })).toEqual([{ family: "ssh-ed25519", detail: "The server closed the connection" }]);
    expect(await note({ answer: "nonsense" })).toEqual([{ family: "ssh-ed25519", detail: "The key exchange failed" }]);
    expect(hybridKex(["curve25519-sha256"])).toBeNull();
    expect(readSshPackets(Buffer.from("SSH-2.0-x\r\n\xff\xff\xff\xff\xff", "latin1"))).toEqual({ payloads: [], ok: false });
    expect(readSshPackets(Buffer.concat([Buffer.from("SSH-2.0-x\r\n"), sshPacket(Buffer.from([2, 7]))])).payloads).toEqual([Buffer.from([2, 7])]);
  });

  it("agrees with ssh2's own server on the opening, with ML-KEM and X25519", async () => {
    const server = new ssh2.Server({ hostKeys: [ed25519HostKey()], algorithms: { kex: ["mlkem768x25519-sha256"] as never } }, (client) => client.on("error", () => undefined));
    server.on("error", () => undefined);
    const port = await listen(server as unknown as Server);
    const outcome = await netSshHybridHostKey("127.0.0.1", port, "mlkem768x25519-sha256", ["ssh-ed25519"], { kex: [], hostKey: [], ciphers: ["aes256-ctr"], macs: ["hmac-sha2-256"], compression: ["none"] }, 2000);
    expect(outcome).toMatchObject({ ok: true });
    expect(outcome.ok && outcome.key.subarray(4, 15).toString()).toBe("ssh-ed25519");
  });
});
