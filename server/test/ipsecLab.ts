// IPsec tunnels as routers and firewalls list them (#334), for ipsec.test.ts and the lab: each vendor's SNMP table, and
// its show commands. Synthetic: laid out like each platform's documented output, with documentation addresses. The SPIs
// in it are made up, and are there to show that none of them is kept.
import type { FakeAgent } from "./helpers.js";

/** An address as an agent sends it. */
const ipBytes = (address: string) => Buffer.from(address.split(".").map(Number));

const E = "1.3.6.1.4.1";

export type CiscoTunnel = { local: string; remote: string; group?: number; cipher?: number; hash?: number; espCipher?: number; espHash?: number; ipsec?: boolean };
/** CISCO-IPSEC-FLOW-MONITOR-MIB: an IKE tunnel for each, and an IPsec tunnel under it unless `ipsec` is false. */
export function setCiscoIpsec(agent: FakeAgent, tunnels: CiscoTunnel[]): FakeAgent {
  tunnels.forEach((item, i) => {
    const [ike, ipsec] = [`${E}.9.9.171.1.2.3.1`, `${E}.9.9.171.1.3.2.1`];
    const index = i + 1;
    const set = (oid: string, value: Buffer | number) => agent.values.set(oid, value);
    set(`${ike}.4.${index}`, ipBytes(item.local));
    set(`${ike}.8.${index}`, ipBytes(item.remote));
    set(`${ike}.11.${index}`, item.group ?? 3);
    set(`${ike}.12.${index}`, item.cipher ?? 3);
    set(`${ike}.13.${index}`, item.hash ?? 3);
    set(`${ike}.35.${index}`, 1);
    if (item.ipsec === false) return;
    set(`${ipsec}.2.${index + 100}`, index);
    set(`${ipsec}.4.${index + 100}`, ipBytes(item.local));
    set(`${ipsec}.5.${index + 100}`, ipBytes(item.remote));
    set(`${ipsec}.17.${index + 100}`, item.espCipher ?? 3);
    set(`${ipsec}.19.${index + 100}`, item.espHash ?? 3);
    set(`${ipsec}.51.${index + 100}`, 1);
  });
  return agent;
}

/** FORTINET-FORTIGATE-MIB fgVpnTunTable: one row for each phase 2. */
export function setFortiIpsec(agent: FakeAgent, rows: { name: string; phase2: string; local: string; remote: string; up: boolean }[]): FakeAgent {
  const table = `${E}.12356.101.12.2.2.1`;
  rows.forEach((row, i) => {
    agent.values.set(`${table}.2.1.${i + 1}`, Buffer.from(row.name));
    agent.values.set(`${table}.3.1.${i + 1}`, Buffer.from(row.phase2));
    agent.values.set(`${table}.4.1.${i + 1}`, ipBytes(row.remote));
    agent.values.set(`${table}.6.1.${i + 1}`, ipBytes(row.local));
    agent.values.set(`${table}.20.1.${i + 1}`, row.up ? 2 : 1);
  });
  return agent;
}

/** JUNIPER-IPSEC-FLOW-MON-MIB: the index is the far gateway's address type, length, and address, and the SA's number. */
export function setJuniperIpsec(agent: FakeAgent, rows: { name: string; local: string; remote: string; mode: number; cipher: number; hash: number; ikeUp?: boolean; ipsec?: boolean }[]): FakeAgent {
  const [ike, ipsec] = [`${E}.2636.3.52.1.1.2.1`, `${E}.2636.3.52.1.2.2.1`];
  rows.forEach((row, i) => {
    const at = `1.4.${row.remote}.${i + 1}`;
    agent.values.set(`${ike}.5.${at}`, ipBytes(row.local));
    agent.values.set(`${ike}.6.${at}`, row.ikeUp === false ? 2 : 1);
    agent.values.set(`${ike}.15.${at}`, row.mode);
    agent.values.set(`${ike}.17.${at}`, row.cipher);
    agent.values.set(`${ike}.18.${at}`, row.hash);
    if (row.ipsec === false) return;
    agent.values.set(`${ipsec}.5.${at}`, ipBytes(row.local));
    agent.values.set(`${ipsec}.25.${at}`, Buffer.from(row.name));
  });
  return agent;
}

const iosEntry = (port: string, local: string, peer: string, transform: string | null) => [
  "",
  `interface: ${port}`,
  `    Crypto map tag: ${port}-head-0, local addr ${local}`,
  "",
  "   protected vrf: (none)",
  "   local  ident (addr/mask/prot/port): (0.0.0.0/0.0.0.0/0/0)",
  "   remote ident (addr/mask/prot/port): (0.0.0.0/0.0.0.0/0/0)",
  `   current_peer ${peer} port 500`,
  "     PERMIT, flags={origin_is_acl,}",
  "    #pkts encaps: 4104, #pkts encrypt: 4104, #pkts digest: 4104",
  "",
  `     local crypto endpt.: ${local}, remote crypto endpt.: ${peer}`,
  "     plaintext mtu 1446, path mtu 1500, ip mtu 1500, ip mtu idb GigabitEthernet1/0/1",
  `     current outbound spi: ${transform ? "0xDEC0DE01(3737181697)" : "0x0(0)"}`,
  "",
  "     inbound esp sas:",
  ...(transform ? ["      spi: 0xDEC0DE02(3737181698)", `        transform: ${transform} ,`, "        in use settings ={Tunnel, }", "        Status: ACTIVE(ACTIVE)"] : []),
];

/** sd-cat1's: an old tunnel to sd-fg1, a current one to a gateway nobody polls, and one that is down. */
export const IOS_IPSEC = [
  ...iosEntry("Tunnel10", "203.0.113.80", "203.0.113.85", "esp-3des esp-sha-hmac"),
  ...iosEntry("Tunnel20", "203.0.113.80", "198.51.100.77", "esp-gcm 256"),
  ...iosEntry("Tunnel30", "203.0.113.80", "198.51.100.78", null),
].join("\n");

export const IOS_IKEV2 = [
  " IPv4 Crypto IKEv2  SA ",
  "",
  "Tunnel-id Local                 Remote                fvrf/ivrf            Status ",
  "1         203.0.113.80/500      198.51.100.77/500     none/none            READY  ",
  "      Encr: AES-CBC, keysize: 256, PRF: SHA512, Hash: SHA512, DH Grp:19, Auth sign: PSK, Auth verify: PSK",
  "      Life/Active Time: 86400/3011 sec",
  "",
  " IPv6 Crypto IKEv2  SA ",
].join("\n");

export const IOS_ISAKMP = [
  "IPv4 Crypto ISAKMP SA",
  "dst             src             state          conn-id status",
  "203.0.113.85    203.0.113.80    QM_IDLE           1001 ACTIVE",
  "",
  "IPv6 Crypto ISAKMP SA",
].join("\n");

export const JUNOS_IPSEC = [
  "ID: 131073 Virtual-system: root, VPN Name: to-branch",
  "  Local Gateway: 192.0.2.61, Remote Gateway: 198.51.100.61",
  "  Local Identity: ipv4_subnet(any:0,[0..7]=0.0.0.0/0)",
  "  Remote Identity: ipv4_subnet(any:0,[0..7]=0.0.0.0/0)",
  "  Version: IKEv2",
  "  DF-bit: clear, Copy-Outer-DSCP Disabled, Bind-interface: st0.3",
  "  Port: 500, Nego#: 3, Fail#: 0, Def-Del#: 0 Flag: 0x600a29",
  "  Direction: inbound, SPI: dec0de03, AUX-SPI: 0",
  "    Mode: Tunnel(0 0), Type: dynamic, State: installed",
  "    Protocol: ESP, Authentication: hmac-sha256-128, Encryption: aes-cbc (256 bits)",
  "  Direction: outbound, SPI: dec0de04, AUX-SPI: 0",
  "    Protocol: ESP, Authentication: hmac-sha256-128, Encryption: aes-cbc (256 bits)",
  "ID: 131074 Virtual-system: root, VPN Name: to-lab",
  "  Local Gateway: 192.0.2.61, Remote Gateway: 198.51.100.62",
  "  Version: IKEv1",
  "  DF-bit: clear, Bind-interface: st0.4",
].join("\n");

export const JUNOS_IKE = [
  "IKE peer 198.51.100.61, Index 2068, Gateway Name: gw-branch",
  "  Role: Initiator, State: UP",
  "  Initiator cookie: deadbeefdec0de05, Responder cookie: deadbeefdec0de06",
  "  Exchange type: IKEv2, Authentication method: Pre-shared-keys",
  "  Local: 192.0.2.61:500, Remote: 198.51.100.61:500",
  "  Algorithms:",
  "   Authentication        : hmac-sha256-128 ",
  "   Encryption            : aes256-cbc",
  "   Pseudo random function: hmac-sha256",
  "   Diffie-Hellman group  : DH-group-20",
  "  Traffic statistics:",
  "   Input  bytes  :                 1012",
].join("\n");

/** sd-fg1's: the other end of sd-cat1's Tunnel10, with two phase 2 pairs, one of them up, and a tunnel that is down. */
export const FORTI_IPSEC = [
  "'to-cat1' 203.0.113.80:0  selectors(total,up): 2/1  rx(pkt,err): 1843/0  tx(pkt,err): 1911/0",
  "'to-depot' 198.51.100.79:0  selectors(total,up): 1/0  rx(pkt,err): 0/0  tx(pkt,err): 0/0",
].join("\n");

export const PANOS_IPSEC = [
  "",
  "GwID/client IP  TnID   Peer-Address           Tunnel(Gateway)                                Algorithm          SPI(in)  SPI(out) life(Sec/KB)             remain-time(Sec)         ",
  "--------------  ----   ------------           ---------------                                ---------          -------  -------- ------------             ----------------         ",
  "1               1      198.51.100.63          branch(gw-branch)                              ESP/A128/SHA1      DEC0DE07 DEC0DE08 3391/Unlimited           3391                     ",
  "2               5      198.51.100.64          campus:any(gw-campus)                          ESP/G256/   /DH20/ML-KEM-768 DEC0DE09 DEC0DE0A 2200/Unlimited           2200                     ",
  "",
  "Show IPSec SA: Total 2 tunnels found. 2 ipsec sa found.",
].join("\n");

export const PANOS_IKE = [
  "",
  "IKEv1 phase-1 SAs",
  "GwID/client IP  Peer-Address           Gateway Name           Role Mode Algorithm             Established     Expiration      V  ST Xt Phase2",
  "--------------  ------------           ------------           ---- ---- ---------             -----------     ----------      -  -- -- ------",
  "1               198.51.100.63          gw-branch              Init Main PSK/ DH2/A128/SHA1    Dec.30 08:01:02 Dec.30 16:01:02 v1 13 1  1     ",
  "",
  "Show IKEv1 IKE SA: Total 2 gateways found. 1 ike sa found.",
  "",
  "IKEv2 SAs",
  "Gateway ID      Peer-Address           Gateway Name           Role SN       Algorithm             Established     Expiration      Xt Child  ST                  ",
  "----------      ------------           ------------           ---- --       ---------             -----------     ----------      -- -----  --                  ",
  "2               198.51.100.64          gw-campus              Resp 41       PSK/DH20/A256/SHA384  Dec.30 09:01:02 Dec.30 17:01:02 0  1      Established         ",
].join("\n");
