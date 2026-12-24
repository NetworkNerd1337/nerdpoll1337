// Masking configurations (#134): every kind of secret the issue names, in a synthetic configuration of each
// platform NerdPoll backs up, comes out as <masked>, and the rest of each line stays as it was. Every secret
// here is a placeholder that starts LABSECRET, so a test can check none survives.
import { describe, expect, it } from "vitest";
import { MASK, maskConfig } from "../src/configs/mask.js";

const surviving = (text: string) => text.match(/LABSECRET\w*/g) ?? [];

/** Each platform's configuration, with the lines that must read as given once masked. */
const CASES: { platform: string; config: string; expect: string[] }[] = [
  {
    platform: "Cisco IOS and IOS-XE",
    config: `hostname cfg-rtr1
enable secret 9 $9$LABSECRETenable
enable password 7 LABSECRET0822
username admin privilege 15 secret 9 $9$LABSECRETuser
username ops password 7 LABSECRETops
snmp-server community LABSECRETcommunity RO
snmp-server host 192.0.2.50 version 2c LABSECRETtraps
snmp-server user nerdpoll NERDPOLL v3 auth sha LABSECRETauth priv aes 128 LABSECRETpriv
tacacs-server host 192.0.2.60 key 7 LABSECRETtacacs
tacacs server TAC1
 address ipv4 192.0.2.61
 key 7 LABSECRETtacacs2
radius server RAD1
 address ipv4 192.0.2.62 auth-port 1812 acct-port 1813
 key LABSECRETradius
crypto isakmp key LABSECRETisakmp address 203.0.113.1
crypto ikev2 keyring KR1
 peer SITE2
  address 203.0.113.2
  pre-shared-key local LABSECRETlocal
  pre-shared-key remote LABSECRETremote
key chain OSPF
 key 1
  key-string 7 LABSECRETchain
interface GigabitEthernet0/0
 ip address 192.0.2.1 255.255.255.0
 ip ospf authentication-key 7 LABSECRETospf
 ip ospf message-digest-key 1 md5 7 LABSECRETmd5
router bgp 64512
 neighbor 192.0.2.9 remote-as 64513
 neighbor 192.0.2.9 password 7 LABSECRETbgp
ntp authentication-key 1 md5 LABSECRETntp 7
dot11 ssid LAB
 wpa-psk ascii 0 LABSECRETwifi
crypto pki certificate chain LAB
 certificate self-signed 01
  3082 0101
-----BEGIN RSA PRIVATE KEY-----
LABSECRETpemline1
LABSECRETpemline2
-----END RSA PRIVATE KEY-----
line vty 0 4
 password 7 LABSECRETvty
 transport input ssh
end`,
    expect: [
      "hostname cfg-rtr1",
      `enable secret 9 ${MASK}`,
      `snmp-server community ${MASK} RO`,
      `snmp-server user nerdpoll NERDPOLL v3 auth sha ${MASK} priv aes 128 ${MASK}`,
      ` key 7 ${MASK}`,
      " key 1",
      `  pre-shared-key local ${MASK}`,
      `crypto isakmp key ${MASK} address 203.0.113.1`,
      ` neighbor 192.0.2.9 password 7 ${MASK}`,
      " neighbor 192.0.2.9 remote-as 64513",
      `ntp authentication-key 1 md5 ${MASK} 7`,
      `-----BEGIN RSA PRIVATE KEY-----\n${MASK}\n-----END RSA PRIVATE KEY-----`,
      " transport input ssh",
    ],
  },
  {
    platform: "Cisco NX-OS",
    config: `hostname cfg-nx1
username admin password 5 $5$LABSECRETnx role network-admin
snmp-server user admin network-admin auth md5 0xLABSECRETnxauth priv aes-128 0xLABSECRETnxpriv localizedkey
snmp-server community LABSECRETnxcomm group network-operator
tacacs-server key 7 "LABSECRETnxtac"
router bgp 64512
  neighbor 192.0.2.20
    password 3 LABSECRETnxbgp`,
    expect: [`username admin password 5 ${MASK} role network-admin`, `snmp-server user admin network-admin auth md5 ${MASK} priv aes-128 ${MASK} localizedkey`],
  },
  {
    platform: "Arista EOS",
    config: `hostname cfg-eos1
username admin privilege 15 role network-admin secret sha512 $6$LABSECRETeos
snmp-server community LABSECRETeoscomm ro
snmp-server user nerdpoll g1 v3 auth sha256 LABSECRETeosauth priv aes LABSECRETeospriv
router bgp 64512
   neighbor 192.0.2.30 password 7 LABSECRETeosbgp`,
    expect: [`username admin privilege 15 role network-admin secret sha512 ${MASK}`],
  },
  {
    platform: "Junos",
    config: `set system host-name cfg-mx1
set system root-authentication encrypted-password "$6$LABSECRETroot"
set system login user ops authentication encrypted-password "$6$LABSECRETops"
set system tacplus-server 192.0.2.60 secret "$9$LABSECRETtac"
set system radius-server 192.0.2.62 secret "$9$LABSECRETrad"
set system ntp authentication-key 1 type md5 value "$9$LABSECRETntp"
set snmp community LABSECRETjcomm authorization read-only
set snmp v3 usm local-engine user nerdpoll authentication-sha authentication-key "$9$LABSECRETjauth"
set snmp v3 usm local-engine user nerdpoll privacy-aes128 privacy-key "$9$LABSECRETjpriv"
set security ike policy P1 pre-shared-key ascii-text "$9$LABSECRETike"
set protocols bgp group EBGP authentication-key "$9$LABSECRETjbgp"
set protocols ospf area 0.0.0.0 interface ge-0/0/0.0 authentication md5 1 key "$9$LABSECRETjospf"
set interfaces ge-0/0/0 unit 0 family inet address 192.0.2.1/24`,
    expect: [
      "set system host-name cfg-mx1",
      `set system ntp authentication-key 1 type md5 value ${MASK}`,
      `set security ike policy P1 pre-shared-key ascii-text ${MASK}`,
      `set snmp community ${MASK} authorization read-only`,
      "set interfaces ge-0/0/0 unit 0 family inet address 192.0.2.1/24",
    ],
  },
  {
    platform: "Huawei VRP",
    config: `sysname cfg-vrp1
aaa
 local-user admin password irreversible-cipher $1c$LABSECRETvrp$
 local-user ops password cipher %^%#LABSECRETvrpops%^%#
super password level 15 cipher %^%#LABSECRETsuper%^%#
snmp-agent community read cipher %^%#LABSECRETvrpcomm%^%#
snmp-agent community write LABSECRETplaincomm
snmp-agent usm-user v3 nerdpoll authentication-mode sha cipher LABSECRETvrpauth privacy-mode aes128 cipher LABSECRETvrppriv
hwtacacs-server template TAC
 hwtacacs-server shared-key cipher LABSECRETvrptac
radius-server template RAD
 radius-server shared-key cipher LABSECRETvrprad
ike peer SITE2
 pre-shared-key cipher LABSECRETvrpike
bgp 64512
 peer 192.0.2.9 password cipher LABSECRETvrpbgp
ospf 1
 area 0.0.0.0
  authentication-mode md5 1 cipher LABSECRETvrpospf
ntp-service authentication-keyid 1 authentication-mode md5 cipher LABSECRETvrpntp`,
    expect: ["sysname cfg-vrp1", `snmp-agent community write ${MASK}`, `  authentication-mode md5 1 cipher ${MASK}`],
  },
  {
    platform: "H3C Comware",
    config: `sysname cfg-h3c1
local-user admin class manage
 password hash $h$6$LABSECRETh3c
snmp-agent usm-user v3 nerdpoll g1 simple authentication-mode sha LABSECRETh3cauth privacy-mode aes128 LABSECRETh3cpriv
radius scheme RAD
 key authentication cipher $c$3$LABSECRETh3crad
 key accounting simple LABSECRETh3cacct`,
    expect: [` key accounting simple ${MASK}`],
  },
  {
    platform: "FortiOS",
    config: `config system global
    set hostname "cfg-fgt1"
end
config system admin
    edit "admin"
        set password ENC SH2LABSECRETfgtadmin
    next
end
config system snmp community
    edit 1
        set name "LABSECRETfgtcomm"
    next
end
config system snmp user
    edit "nerdpoll"
        set auth-pwd ENC LABSECRETfgtauth
        set priv-pwd ENC LABSECRETfgtpriv
    next
end
config user tacacs+
    edit "TAC"
        set key ENC LABSECRETfgttac
    next
end
config vpn ipsec phase1-interface
    edit "SITE2"
        set psksecret ENC LABSECRETfgtpsk
    next
end
config router bgp
    config neighbor
        edit "192.0.2.9"
            set password ENC LABSECRETfgtbgp
        next
    end
end
config system interface
    edit "port1"
        set name "port1"
    next
end`,
    expect: [`        set name ${MASK}`, `        set psksecret ${MASK}`, '    set hostname "cfg-fgt1"', '        set name "port1"'],
  },
  {
    platform: "PAN-OS",
    config: `mgt-config {
  users {
    admin {
      phash $1$LABSECRETpan;
    }
  }
}
deviceconfig {
  system {
    hostname cfg-pa1;
    snmp-setting {
      access-setting {
        version {
          v2c {
            snmp-community-string LABSECRETpancomm;
          }
        }
      }
    }
  }
}
<entry name="SITE2"><authentication><pre-shared-key><key>-AQ==LABSECRETpanpsk</key></pre-shared-key></authentication></entry>
<radius><server><entry name="R1"><secret>LABSECRETpanrad</secret></entry></server></radius>`,
    expect: ["      phash <masked>;", "    hostname cfg-pa1;", `<entry name="SITE2"><authentication><pre-shared-key><key>${MASK}</key></pre-shared-key></authentication></entry>`],
  },
  {
    platform: "MikroTik RouterOS",
    config: `/system identity set name=cfg-mt1
/user add group=full name=ops password=LABSECRETmtuser
/snmp community set [ find default=yes ] name=LABSECRETmtcomm
/snmp community add authentication-password=LABSECRETmtauth encryption-password=LABSECRETmtpriv name=nerdpoll
/ip ipsec identity add peer=SITE2 secret=LABSECRETmtpsk
/routing bgp connection add name=PEER1 remote.address=192.0.2.9 tcp-md5-key=LABSECRETmtbgp
/interface wireless security-profiles add name=LAB wpa2-pre-shared-key=LABSECRETmtwifi
/radius add address=192.0.2.62 secret=LABSECRETmtrad service=login`,
    expect: ["/system identity set name=cfg-mt1", `/radius add address=192.0.2.62 secret=${MASK} service=login`],
  },
];

describe("masking configurations (#134)", () => {
  for (const item of CASES) {
    it(`masks every secret in a ${item.platform} configuration, and keeps the rest`, () => {
      const { text, masked } = maskConfig(item.config);
      expect(surviving(text)).toEqual([]);
      expect(masked).toBeGreaterThanOrEqual(new Set(item.config.match(/^.*LABSECRET.*$/gm)).size - 1);
      for (const line of item.expect) expect(text).toContain(line);
    });
  }

  it("leaves a configuration without secrets as it was, and masks text it has already masked no further", () => {
    const plain = "hostname sw1\ninterface Gi1\n description uplink to core\n switchport mode trunk\nend";
    expect(maskConfig(plain)).toEqual({ text: plain, masked: 0 });
    const once = maskConfig(CASES[0]!.config).text;
    expect(maskConfig(once)).toEqual({ text: once, masked: 0 });
  });
});
