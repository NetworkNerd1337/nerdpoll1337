import { afterEach, describe, expect, it } from "vitest";
import { collectDevice } from "../src/discovery/collect.js";
import { ReadTracker } from "../src/discovery/reads.js";
import { SnmpTimeoutError, type SnmpClient, type SnmpCredential } from "../src/discovery/snmp.js";
import { identifyDevice, realSerial } from "../src/discovery/vendorFacts.js";
import { identify, roleToStore } from "../src/mibs/vendors.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

/**
 * Vendor coverage over SNMP (#282, #283, #284). The descriptions, sysObjectIDs,
 * and layouts of values are those devices answer with; names, addresses, and
 * serial numbers are made up.
 */

const E = "1.3.6.1.4.1";
const NET_SNMP = `${E}.8072.3.2.10`;

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

function agentOf(sysObjectId: string, sysDescr: string, more: Record<string, string | number> = {}): FakeAgent {
  const agent = syntheticDevice({ sysName: "dev1.example.com", sysObjectId, sysDescr, interfaces: [{ ifIndex: 1, name: "eth0", ip: "192.0.2.10" }] });
  for (const [oid, value] of Object.entries(more)) agent.values.set(oid, typeof value === "string" ? Buffer.from(value) : value);
  return agent;
}

const credential = { kind: "snmp_v2c", community: "public" } as SnmpCredential;
const clientOf = (agent: FakeAgent): SnmpClient => fakeSnmpFactory({ "192.0.2.10": { ...agent, community: "public" } })("192.0.2.10", credential, { port: 161, timeoutMs: 100, retries: 0 });

async function poll(sysObjectId: string, sysDescr: string, more: Record<string, string | number> = {}) {
  const device = await collectDevice(clientOf(agentOf(sysObjectId, sysDescr, more)), "192.0.2.10");
  const { vendor, platform, osVersion, role } = identifyDevice(device);
  return { vendor, platform, osVersion, role, model: device.model, serial: device.serial };
}

type Row = [sysObjectId: string, sysDescr: string, vendor: string, platform: string, role: string, osVersion?: string, model?: string];

describe("identification by the system group", () => {
  it.each<Row>([
    // UniFi, whose switches answer with other makers' agents.
    [NET_SNMP, "Linux UBNT 4.4.153 #0 Tue Jan 7 08:00:00 2025 mips", "Ubiquiti", "UniFi", "switch"],
    [NET_SNMP, "USW-Flex 5.76.7.13442", "Ubiquiti", "UniFi", "switch", "5.76.7.13442", "USW-Flex"],
    [`${E}.4413`, "US-24-250W, 5.43.18.12487, Linux 3.6.5", "Ubiquiti", "UniFi", "switch", "5.43.18.12487", "US-24-250W"],
    [`${E}.4413`, "UBNT US48PRO - 48 GE POE + 4 XE, 4.0.19.9951, Linux 3.6.5", "Ubiquiti", "UniFi", "switch", "4.0.19.9951", "US48PRO"],
    [E, "AC5P USW Pro XG Aggregation Managed Switch, 7.6.11.17272", "Ubiquiti", "UniFi", "switch", "7.6.11.17272", "USW Pro XG Aggregation"],
    [`${E}.41112.1`, "USW GigaBit Ethernet Switch, firmware 5.76.7.13442", "Ubiquiti", "UniFi", "switch", "5.76.7.13442"],
    [`${E}.41112`, "UAP-nanoHD 5.60.3.12934", "Ubiquiti", "UniFi", "wireless", "5.60.3.12934", "UAP-nanoHD"],
    [`${E}.41112`, "U-LTE-Pro-EU 6.6.57.15206", "Ubiquiti", "UniFi", "wireless", "6.6.57.15206", "U-LTE-Pro-EU"],
    [NET_SNMP, "Ubiquiti UniFi UCG-Ultra 6.0.17 Linux 5.4.213 ipq5322", "Ubiquiti", "UniFi", "router", "6.0.17", "UCG-Ultra"],
    [NET_SNMP, "USP-RPS 6.6.61.15179", "Ubiquiti", "UniFi", "power", "6.6.61.15179", "USP-RPS"],
    [`${E}.4413`, "EdgeSwitch 24-Port 250W, 1.0.1.4720839, Linux 3.6.5-f4a26ed5", "Ubiquiti", "EdgeSwitch", "switch", "1.0.1.4720839", "EdgeSwitch 24-Port 250W"],
    [`${E}.10002.1`, "EdgeSwitch 8XP, 2.1.0", "Ubiquiti", "EdgeSwitch", "switch", "2.1.0", "EdgeSwitch 8XP"],
    [`${E}.41112.1.5`, "EdgeOS v1.8.0.4853089.160219.1607", "Ubiquiti", "EdgeOS", "router", "1.8.0"],
    [`${E}.41112.1.5`, "EdgeRouter Lite", "Ubiquiti", "EdgeOS", "router", "", "EdgeRouter Lite"],
    [`${E}.41112.1.4`, "Linux 2.6.32.71 #1 Mon Dec 19 17:17:06 EET 2016 mips", "Ubiquiti", "airOS", "wireless"],
    // Cisco products beside the switches and routers (#294, #295).
    [`${E}.9.1.2530`, "Cisco IOS Software [Cupertino], C9800 Software (C9800_IOSXE-K9), Version 17.9.4a, RELEASE SOFTWARE (fc3)", "Cisco", "Cisco IOS-XE", "wireless", "17.9.4a"],
    [`${E}.9.1.2406`, "Cisco Firepower Threat Defense, Version 7.4.1.1 (Build 12), ASA Version 9.20(2)201", "Cisco", "Cisco FTD", "firewall", "7.4.1.1"],
    [`${E}.9.1.2406`, "Cisco Secure Firewall Threat Defense, Version 7.6.0 (Build 113), ASA Version 9.22(1)1", "Cisco", "Cisco FTD", "firewall", "7.6.0"],
    [`${E}.9.1.2114`, "Cisco Adaptive Security Appliance Version 9.16(4)", "Cisco", "Cisco ASA", "firewall", "9.16(4)"],
    [`${E}.9.12.3.1.3.375`, "Cisco SAN-OS(tm) m9100, Software (m9100-s2ek9-mz), Version 3.3(2), RELEASE SOFTWARE", "Cisco", "Cisco SAN-OS", "switch", "3.3(2)"],
    [`${E}.9.12.3.1.3.375`, "Cisco NX-OS(tm) m9100, Software (m9100-s2ek9-mz), Version 5.2(8h), RELEASE SOFTWARE", "Cisco", "Cisco NX-OS", "switch", "5.2(8h)"],
    [`${E}.9.1.2139`, "", "Cisco", "Cisco ISE", "server"],
    [`${E}.9.1.1423`, "Linux ise1 4.18.0-372.9.1.el8.x86_64", "Cisco", "Cisco ISE", "server"],
    [`${E}.9.1.1`, "Cisco Identity Services Engine, Version 3.2.0.542", "Cisco", "Cisco ISE", "server", "3.2.0.542"],
    // Aruba and HPE.
    [`${E}.11.2.3.7.11.181.21`, "Aruba JL256A 2930F-48G-PoE+-4SFP+ Switch, revision WC.16.11.0014, ROM WC.16.01.0010", "HPE", "HPE ProCurve", "switch", "WC.16.11.0014", "JL256A 2930F-48G-PoE+-4SFP+"],
    [`${E}.11.2.3.7.11.139`, "HP J9775A 2530-48G Switch, revision YA.16.11.0014, ROM YA.15.20 (/ws/build) (Formerly ProCurve)", "HPE", "HPE ProCurve", "switch", "YA.16.11.0014", "J9775A 2530-48G"],
    [`${E}.11.2.3.7.11.200`, "Aruba Instant On 1930 48G Class4 PoE 4SFP/SFP+ 370W Switch JL686A, InstantOn_1930_1.0.5.0 (139), Linux 4.4.120", "HPE", "HPE ProCurve", "switch", "1.0.5.0", "JL686A"],
    [`${E}.11.2.3.7.11.167`, "HPE OfficeConnect Switch 1820 8G J9979A, PT.02.01, Linux 3.6.5-79c95a77", "HPE", "HPE ProCurve", "switch", "PT.02.01", "J9979A"],
    [`${E}.47196.4.1.1.1.303`, "Aruba JL727A 6200F 48G CL4 4SFP+370W Swch ML.10.07.0005", "HPE", "ArubaOS-CX", "switch", "ML.10.07.0005", "JL727A 6200F 48G CL4 4SFP+370W"],
    [`${E}.47196.4.1.1.1.100`, "", "HPE", "ArubaOS-CX", "switch"],
    [`${E}.14823.1.1.32`, "ArubaOS (MODEL: Aruba7210), Version 8.2.0.2 (62929)", "Aruba", "ArubaOS", "wireless", "8.2.0.2", "7210"],
    [`${E}.14823.1.2.107`, "AOS-8 (MODEL: 515), Version 8.13.0.1-8.13.0.1 LSR", "Aruba", "ArubaOS", "wireless", "8.13.0.1-8.13.0.1", "515"],
    // Check Point and Fortinet, by what the sysObjectID says.
    [`${E}.2620.1.6.123.1.49`, "Linux gw1 2.6.18-92cpx86_64 #1 SMP x86_64", "Check Point", "Check Point Gaia", "firewall"],
    [`${E}.12356.101.1.644`, "", "Fortinet", "FortiOS", "firewall"],
    [`${E}.12356.101.1.15000`, "Our Windows-side firewall, room 10.20.30", "Fortinet", "FortiOS", "firewall"],
    [`${E}.12356.106.1.2485`, "", "Fortinet", "FortiSwitchOS", "switch"],
    [`${E}.12356.120.10.23113`, "Lobby", "Fortinet", "FortiAP", "wireless"],
    [`${E}.12356.103.3.64`, "Logs", "Fortinet", "FortiAnalyzer", "server"],
    [`${E}.12356.103.1.64`, "", "Fortinet", "FortiManager", "server"],
    // Cisco IOS-XE, which often calls itself IOS (#291), and classic IOS, which stays IOS.
    [`${E}.9.1.2436`, "Cisco IOS Software [Everest], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 16.6.7, RELEASE SOFTWARE (fc2)", "Cisco", "Cisco IOS-XE", "switch", "16.6.7"],
    [`${E}.9.1.2989`, "Cisco IOS Software [Dublin], c8000be Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.12.3, RELEASE SOFTWARE (fc7)", "Cisco", "Cisco IOS-XE", "router", "17.12.3"],
    [`${E}.9.1.1641`, "Cisco IOS Software [Everest], Catalyst L3 Switch Software (CAT3K_CAA-UNIVERSALK9-M), Version 16.9.6, RELEASE SOFTWARE (fc2)", "Cisco", "Cisco IOS-XE", "switch", "16.9.6"],
    [`${E}.9.1.2068`, "Cisco IOS Software, ISR Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 15.5(3)S1a, RELEASE SOFTWARE (fc1)", "Cisco", "Cisco IOS-XE", "router", "15.5(3)S1a"],
    [`${E}.9.1.2068`, "Cisco IOS Software, ISR4000 Software, Version 17.6.5", "Cisco", "Cisco IOS-XE", "router", "17.6.5"],
    [`${E}.9.1.1`, "Cisco IOS Software, C800 Software (C800-UNIVERSALK9-M), Version 15.7(3)M8, RELEASE SOFTWARE (fc1)", "Cisco", "Cisco IOS", "router", "15.7(3)M8"],
    [`${E}.9.1.1208`, "Cisco IOS Software, C2960S Software (C2960S-UNIVERSALK9-M), Version 12.2(55)SE3, RELEASE SOFTWARE (fc1)", "Cisco", "Cisco IOS", "switch", "12.2(55)SE3"],
    [`${E}.9.1.2658`, "Cisco IOS XR Software (8000), Version 24.1.2 Copyright (c) 2013-2024 by Cisco Systems, Inc.", "Cisco", "Cisco IOS-XR", "router", "24.1.2"],
    [`${E}.30065.1.3011.7280`, "Arista Networks EOS version 4.33.6M running on an Arista Networks DCS-7280SR2A-48YC6-M", "Arista Networks", "Arista EOS", "switch", "4.33.6M", "DCS-7280SR2A-48YC6-M"],
    // NETGEAR, TP-Link, Meraki, Dell, F5.
    [`${E}.4526.100.4.32`, "GS724Tv4 ProSafe 24-port Gigabit Ethernet Smart Switch, 6.3.1.11, B1.0.0.4", "NETGEAR", "NETGEAR switch", "switch", "6.3.1.11", "GS724Tv4"],
    [`${E}.4526.100.1.45`, "NETGEAR M4350-24G4XF 24x1G Copper 4x10G SFP+ Managed Switch, 14.0.6.13, 1.0.0.15", "NETGEAR", "NETGEAR switch", "switch", "14.0.6.13", "M4350-24G4XF"],
    [`${E}.89.1.1.1.3.6.1.4.1.4526.100.4.25`, "24-Port Gigabit Smart Switch with PoE and 4 SFP uplinks", "NETGEAR", "NETGEAR switch", "switch"],
    [`${E}.11863.5.190`, "Omada 18-Port Gigabit Smart Switch with 16-Port PoE+", "TP-Link", "TP-Link switch", "switch"],
    [`${E}.16972`, "0.9.1 0.2 v0076.0 Build 170919 Rel.61201n", "TP-Link", "TP-Link router", "router", "0.9.1"],
    [`${E}.29671.2.111`, "Meraki MX65W Cloud Managed Router", "Cisco Meraki", "Meraki", "firewall", "", "MX65W"],
    [`${E}.29671.2.45`, "=Meraki MR28 Cloud Managed AP", "Cisco Meraki", "Meraki", "wireless", "", "MR28"],
    [`${E}.29671.2.55`, "Cisco Wireless CW9176I Cloud Managed AP", "Cisco Meraki", "Meraki", "wireless", "", "CW9176I"],
    [`${E}.29671.2.388`, "C9300 - 48 Cisco UPOE, Modular Uplinks", "Cisco Meraki", "Meraki", "switch", "", "C9300"],
    [`${E}.674.10895.3064`, "Dell EMC Networking N1524P, 6.6.0.13, Linux 3.6.5, Not Available", "Dell", "Dell OS6", "switch", "6.6.0.13", "N1524P"],
    [`${E}.674.10895.3024`, "Powerconnect 8024F, 5.1.8.2, VxWorks 6.6", "Dell", "Dell PowerConnect", "switch", "5.1.8.2", "Powerconnect 8024F"],
    [`${E}.674.11000.5000.100.2.1.9`, '"Dell SmartFabric OS10 Enterprise.\nSystem Description: OS10 Enterprise.\r\nOS Version: 10.6.1.0.\r\nSystem Type: S4128T-ON"', "Dell", "Dell OS10", "switch", "10.6.1.0", "S4128T-ON"],
    [`${E}.6027.1.3.30`, "Dell EMC Networking OS\nOperating System Version: 2.0\r\nApplication Software Version: 9.14(1.7)\r\nSeries: S4048T-ON\r\n", "Dell (Force10)", "Dell OS9", "switch", "9.14(1.7)", "S4048T-ON"],
    [`${E}.674.10895.5027`, "ArubaOS (MODEL: Dell PowerConnect W-7210 Controller), Version 6.4.4.8 (55228)", "Dell", "ArubaOS", "wireless", "6.4.4.8", "PowerConnect W-7210 Controller"],
    [`${E}.674.10895.5000.300.1.9`, "SONiC Software Version: SONiC.4.5.1-Enterprise_Standard - HwSku: DellEMC-S5248f-P-25G-DPB - Distribution: Debian 11.11", "Dell", "SONiC", "switch", "4.5.1-Enterprise_Standard", "DellEMC-S5248f-P-25G-DPB"],
    [`${E}.3375.2.1.3.4.43`, "BIG-IP Virtual Edition : Linux 3.10.0-862.14.4.el7.ve.x86_64 : BIG-IP software release 14.1.5.1, build 0.0.6", "F5", "F5 BIG-IP", "load balancer", "14.1.5.1"],
    [`${E}.12276.1.3.1.1`, "F5 rSeries-r5600 : Linux 3.10.0-1160.119.1.f5.8.el7.x86_64 : Appliance services version 1.8.4-28990", "F5", "F5OS", "load balancer", "1.8.4", "rSeries-r5600"],
    // The vendors of #284.
    [`${E}.890.1.15`, "XGS1935-52", "Zyxel", "Zyxel switch", "switch", "", "XGS1935-52"],
    [`${E}.890.1.5.8.20`, "GS-4012F", "Zyxel", "Zyxel switch", "switch", "", "GS-4012F"],
    [`${E}.890.1.6`, "ZyWALL USG 300", "Zyxel", "Zyxel firewall", "firewall", "", "ZyWALL USG 300"],
    [NET_SNMP, "USG FLEX 100H", "Zyxel", "Zyxel firewall", "firewall", "", "USG FLEX 100H"],
    [`${E}.890.1.15`, "NWA3560-N", "Zyxel", "Zyxel wireless", "wireless", "", "NWA3560-N"],
    [`${E}.7367`, "DrayTek Corporation, Router Model: Vigor2920 Series, Version: 3.8.8.2, Build Date/Time:May 21 2018 16:45:55", "DrayTek", "DrayOS", "router", "3.8.8.2", "Vigor2920"],
    [NET_SNMP, "DrayTek Corporation, Router Model: Vigor3900, Version: 1.4.4, Build Date/Time: 2019-07-08 03:36:57", "DrayTek", "DrayOS", "router", "1.4.4", "Vigor3900"],
    [`${E}.44194.14.1.61`, "EnGenius ECS1528P", "EnGenius", "EnGenius switch", "switch", "", "ECS1528P"],
    [`${E}.14125`, "Wireless Access Point", "EnGenius", "EnGenius wireless", "wireless"],
    [`${E}.42397`, "GWN7822P", "Grandstream", "Grandstream switch", "switch", "", "GWN7822P"],
    [NET_SNMP, "Linux HT8XX 3.4.20-rt31-dvf-v1.2.6.1-rc2 #54 PREEMPT armv5tejl", "Grandstream", "Grandstream voice", "phone", "", "HT8XX"],
    [`${E}.27662`, "Pepwave MAX HD4", "Peplink", "Peplink", "router", "", "Pepwave MAX HD4"],
    [`${E}.2604.5`, "Linux localhost 4.14.302 #2 SMP x86_64", "Sophos", "Sophos Firewall", "firewall"],
    [NET_SNMP, "Linux utm.example.com 3.12.74-0.327535988.gc5bb1a9-smp64 #1 SMP x86_64", "Sophos", "Sophos UTM", "firewall"],
    [`${E}.207.1.14.120`, "Allied Telesis router/switch, Software (AlliedWare Plus) Version 5.4.8-2.1", "Allied Telesis", "AlliedWare Plus", "switch", "5.4.8-2.1"],
    [`${E}.207.1.14.114`, "Allied Telesis router/switch, AW+ v5.4.7-2.1", "Allied Telesis", "AlliedWare Plus", "switch", "5.4.7-2.1"],
    [`${E}.207.1.4.167`, "AT-GS950/24 Gigabit Ethernet WebSmart Switch", "Allied Telesis", "Allied Telesis switch", "switch", "", "AT-GS950/24"],
    [`${E}.207.1.13.27`, "AT-TQ4600 version 4.0.1.07", "Allied Telesis", "Allied Telesis wireless", "wireless", "4.0.1.07", "AT-TQ4600"],
    [`${E}.20992.2.66`, "Cradlepoint W1855, Firmware Version 7.26.80.3e46056c17", "Cradlepoint", "NetCloud OS", "router", "7.26.80", "W1855"],
    ["1.3.6.1.2.1", "SuperSwitch MBM-XEM-002 Firmware revision: 2.1.3-25", "Supermicro", "Supermicro switch", "switch", "2.1.3-25", "MBM-XEM-002"],
    [`${E}.33049.1.1.1.1012`, "Mellanox SX1012,MLNX-OS,SWvSX_3.4.0012", "NVIDIA (Mellanox)", "NVIDIA Onyx", "switch", "3.4.0012", "SX1012"],
    [`${E}.40310`, "Cumulus-Linux 5.16.1 (Linux Kernel 6.1.123-1+cl5.16.0u7)", "NVIDIA (Cumulus)", "Cumulus Linux", "switch", "5.16.1"],
    [`${E}.40310`, "Linux", "NVIDIA (Cumulus)", "Cumulus Linux", "switch"],
    [NET_SNMP, "Linux leaf1 4.19.0-cl-1-amd64 #1 SMP Cumulus 4.19.94-1+cl4.2.1u1 (2020-08-28) x86_64", "NVIDIA (Cumulus)", "Cumulus Linux", "switch", "4.2.1"],
  ])("%s %s", (oid, descr, vendor, platform, role, osVersion = "", model = "") => {
    expect(identify(oid, descr, 6)).toMatchObject({ vendor, platform, role, osVersion });
    expect(identify(oid, descr, 6).model ?? "").toBe(model);
    // Some agents write the sysObjectID with a leading dot.
    expect(identify(`.${oid}`, descr, 6)).toMatchObject({ vendor, platform, role });
  });

  it("leaves what a Linux host, a Broadcom agent, or a text about something else says as it was", () => {
    expect(identify(NET_SNMP, "Linux web1 6.1.0-18-amd64 #1 SMP", 72)).toMatchObject({ vendor: "Net-SNMP", platform: "Linux", role: "server", osVersion: "6.1.0-18-amd64" });
    expect(identify(NET_SNMP, "US East office, UK London")).toMatchObject({ vendor: "Net-SNMP", platform: "" });
    expect(identify(`${E}.4413`, "Some switch, 1.0.0.1", 6)).toMatchObject({ vendor: "Broadcom", platform: "", role: "router" });
    expect(identify(`${E}.9.1.2494`, "Cisco IOS Software, IOS-XE Software, Version 17.9.4 for USW-Flex 5.76.7.13442")).toMatchObject({ vendor: "Cisco", platform: "Cisco IOS-XE" });
    expect(identify("", "")).toEqual({ vendor: "", platform: "", osVersion: "", role: "", enterprise: null });
  });
});

describe("facts from the vendor's MIB", () => {
  it("fill in what the standard MIBs lack", async () => {
    expect(await poll(`${E}.12356.101.1.644`, "", { [`${E}.12356.101.4.1.1.0`]: "v7.2.6,build1575,230926 (GA.F)", [`${E}.12356.100.1.1.1.0`]: "FGT60F0000000001" }))
      .toEqual({ vendor: "Fortinet", platform: "FortiOS", role: "firewall", osVersion: "7.2.6", model: "", serial: "FGT60F0000000001" });
    expect(await poll(`${E}.12356.106.1.1486`, "", { [`${E}.12356.106.4.1.1.0`]: "FortiSwitch-148F-FPOE v7.6.0,build1015,240812 (GA)" }))
      .toMatchObject({ platform: "FortiSwitchOS", osVersion: "7.6.0", model: "FortiSwitch-148F-FPOE" });
    expect(await poll(`${E}.12356.120.10.23113`, "Lobby", { [`${E}.12356.120.1.1.0`]: "FP231G-v7.4-build0771", [`${E}.12356.120.1.2.0`]: "FP231G0000000001" }))
      .toMatchObject({ role: "wireless", osVersion: "7.4", model: "FP231G", serial: "FP231G0000000001" });
    expect(await poll(`${E}.11863.5.190`, "Omada 18-Port Gigabit Smart Switch with 16-Port PoE+", { [`${E}.11863.6.1.1.5.0`]: "SG2218P 1.20", [`${E}.11863.6.1.1.6.0`]: "1.20.4 Build 20241205 Rel.64944", [`${E}.11863.6.1.1.8.0`]: "2200000000001" }))
      .toMatchObject({ osVersion: "1.20.4 Build 20241205", model: "SG2218P", serial: "2200000000001" });
    // An older one, with RMON2-MIB instead.
    expect(await poll(`${E}.11863.1.1.5`, "JetStream 8-Port Gigabit L2 Managed Switch with 2 SFP Slots", { "1.3.6.1.2.1.16.19.2.0": "1.9.11 Build 20150714 Rel.61832(s)", "1.3.6.1.2.1.16.19.3.0": "TL-SG3210 2.0" }))
      .toMatchObject({ osVersion: "1.9.11 Build 20150714", model: "TL-SG3210" });
    expect(await poll(`${E}.4526.100.4.55`, "GS324TP S350 Series 24-Port Gigabit Ethernet PoE+ Smart Managed Pro Switch", { [`${E}.4526.11.1.1.1.13.0`]: "1.0.0.45", [`${E}.4526.11.1.1.1.4.0`]: "5000000000001" }))
      .toMatchObject({ vendor: "NETGEAR", osVersion: "1.0.0.45", model: "GS324TP", serial: "5000000000001" });
    expect(await poll(`${E}.11.2.3.7.11.84`, "HP J9146A E2910al-24G-PoE Switch, revision W.15.08.0012, ROM W.14.06", { [`${E}.11.2.36.1.1.2.9.0`]: "AB123CD45E" }))
      .toMatchObject({ osVersion: "W.15.08.0012", model: "J9146A E2910al-24G-PoE", serial: "AB123CD45E" });
    expect(await poll(`${E}.674.10895.3064`, "Dell EMC Networking N1524P, 6.6.0.13, Linux 3.6.5", { [`${E}.674.10895.3000.1.2.100.8.1.4.1`]: "ABCDEF1" })).toMatchObject({ model: "N1524P", serial: "ABCDEF1" });
    expect(await poll(`${E}.3375.2.1.3.4.43`, "Linux lb1 2.6.32-279.19.1.el6.f5.x86_64", { [`${E}.3375.2.1.3.5.2.0`]: "BIG-IP Virtual Edition", [`${E}.3375.2.1.4.2.0`]: "11.5.1", [`${E}.3375.2.1.3.3.3.0`]: "00000000-0000-0000-000000000001" }))
      .toMatchObject({ platform: "F5 BIG-IP", osVersion: "11.5.1", model: "BIG-IP Virtual Edition", serial: "00000000-0000-0000-000000000001" });
  });

  it("say what a device with a plain Linux agent is", async () => {
    const gaia = { [`${E}.2620.1.6.4.1.0`]: "R80.30", [`${E}.2620.1.6.16.3.0`]: "LR000000001", [`${E}.2620.1.6.16.7.0`]: "Check Point 23900" };
    const expected = { vendor: "Check Point", platform: "Check Point Gaia", role: "firewall", osVersion: "R80.30", model: "Check Point 23900", serial: "LR000000001" };
    expect(await poll(NET_SNMP, "Linux vsx1 2.6.18-92cpx86_64 #1 SMP x86_64", gaia)).toEqual(expected);
    expect(await poll(`${E}.2620.1.6.123.1.64`, "Linux vsx1 2.6.18-92cpx86_64 #1 SMP x86_64", gaia)).toEqual(expected);
    // An access point whose name is still the default is no switch.
    expect(await poll(NET_SNMP, "Linux UBNT 4.4.153 #0 mips", { [`${E}.41112.1.6.3.3.0`]: "U6-Pro", [`${E}.41112.1.6.3.6.0`]: "6.6.57.15206" })).toMatchObject({ platform: "UniFi", role: "wireless", model: "U6-Pro", osVersion: "6.6.57.15206" });
    // airMAX, by IEEE802dot11-MIB: the row's index is the radio's.
    expect(await poll(`${E}.10002.1`, "Linux 2.6.32.68 #1 Thu Aug 22 16:38:44 EEST 2019 mips", { "1.2.840.10036.3.1.2.1.3.7": "LiteBeam 5AC Gen2", "1.2.840.10036.3.1.2.1.4.7": "WA.ar934x.v8.7.4.45112.210415.1103" }))
      .toMatchObject({ vendor: "Ubiquiti", platform: "airOS", role: "wireless", model: "LiteBeam 5AC Gen2", osVersion: "8.7.4" });
    expect(await poll(`${E}.10002.1`, "Linux 3.3.8 #1 mips", { "1.2.840.10036.3.1.2.1.3.6": "UAP" })).toMatchObject({ platform: "UniFi", model: "UAP" });
    expect(await poll(`${E}.10002.1`, "Linux 2.6.32.71 #1 mips", { [`${E}.41112.1.5.1.1.0`]: "EP-54V-150W", [`${E}.41112.1.5.1.3.0`]: "EP.v1.6.0" })).toMatchObject({ platform: "EdgePower", role: "power", model: "EP-54V-150W", osVersion: "1.6.0" });
    // A Linux server stays one.
    expect(await poll(NET_SNMP, "Linux web1 6.1.0-18-amd64 #1 SMP")).toEqual({ vendor: "Net-SNMP", platform: "Linux", role: "server", osVersion: "6.1.0-18-amd64", model: "", serial: "" });
  });

  it("come from the vendors of #284 too", async () => {
    expect(await poll(`${E}.890.1.15`, "XGS4600-32F", { [`${E}.890.1.15.3.1.6.0`]: "V4.70(ABBI.2) | 12/17/2021", [`${E}.890.1.15.3.1.11.0`]: "XGS4600-32F", [`${E}.890.1.15.3.1.12.0`]: "S200Y00000001" }))
      .toEqual({ vendor: "Zyxel", platform: "Zyxel switch", role: "switch", osVersion: "4.70(ABBI.2)", model: "XGS4600-32F", serial: "S200Y00000001" });
    expect(await poll(NET_SNMP, "USG FLEX 100H", { [`${E}.890.1.15.3.1.6.0`]: "1.31(ABXF.0)" })).toMatchObject({ vendor: "Zyxel", osVersion: "1.31(ABXF.0)", model: "USG FLEX 100H" });
    expect(await poll(NET_SNMP, "Linux Grandstream 4.4.60 #1 SMP PREEMPT aarch64", { [`${E}.42397.1.1.2.1.0`]: "GWN7660", [`${E}.42397.1.1.2.4.0`]: "1.0.25.41\0" }))
      .toMatchObject({ vendor: "Grandstream", platform: "Grandstream wireless", role: "wireless", model: "GWN7660", osVersion: "1.0.25.41" });
    expect(await poll(NET_SNMP, "Linux UCM6308 4.4.194 #1 SMP aarch64", { [`${E}.12581.2.2.1.0`]: "UCM6308", [`${E}.12581.2.2.3.0`]: "1.0.33.42", [`${E}.12581.2.2.4.0`]: "TESTSERIAL01" }))
      .toMatchObject({ platform: "Grandstream voice", role: "server", model: "UCM6308", osVersion: "1.0.33.42", serial: "TESTSERIAL01" });
    expect(await poll(`${E}.27662`, "Pepwave MAX HD4", { [`${E}.23695.200.1.1.1.1.1.0`]: "Pepwave MAX HD4", [`${E}.23695.200.1.1.1.1.2.0`]: "0000-0000-0001", [`${E}.23695.200.1.1.1.1.3.0`]: "8.0.0s010 build 4198" }))
      .toMatchObject({ vendor: "Peplink", role: "router", osVersion: "8.0.0s010 build 4198", serial: "0000-0000-0001" });
    expect(await poll(`${E}.2604.5`, "Linux localhost 6.6.116 #1 SMP x86_64", { [`${E}.2604.5.1.1.2.0`]: "XGS2100_RL01_SFOS", [`${E}.2604.5.1.1.3.0`]: "22.0.2 MR-2-Build546", [`${E}.2604.5.1.1.4.0`]: "X20000000000001" }))
      .toMatchObject({ platform: "Sophos Firewall", model: "XGS2100", osVersion: "22.0.2 MR-2-Build546", serial: "X20000000000001" });
    const board = `${E}.207.8.4.4.3.21.1.1`;
    expect(await poll(`${E}.207.1.14.120`, "Allied Telesis router/switch, Software (AlliedWare Plus) Version 5.4.8-2.1", { [`${board}.4.1.1`]: "AT-SBx908 GEN2", [`${board}.4.1.3`]: "AT-PWR1200", [`${board}.8.1.1`]: "A00000000000001", [`${board}.8.1.3`]: "A00000000000002" }))
      .toMatchObject({ platform: "AlliedWare Plus", model: "AT-SBx908 GEN2", osVersion: "5.4.8-2.1", serial: "A00000000000001" });
  });

  it("name a Supermicro management controller, whose agent is ATEN's or Net-SNMP's", async () => {
    const values = { [`${E}.21317.1.5.1.0`]: 1, [`${E}.21317.1.5.2.0`]: 74, [`${E}.21317.1.5.7.0`]: 11, [`${E}.21317.1.16.3.4.0`]: "SYS-1019P-WTR", [`${E}.21317.1.16.3.6.0`]: "S01234567890123" };
    for (const agent of [`${E}.21317`, NET_SNMP]) {
      expect(await poll(agent, "Linux (none) 3.18.0 #1 armv6l", values)).toEqual({ vendor: "Supermicro", platform: "Supermicro BMC", role: "server", osVersion: "1.74.11", model: "SYS-1019P-WTR", serial: "S01234567890123" });
    }
    // Older firmware has no build number. An ATEN device without these objects is ATEN's.
    expect(await poll(NET_SNMP, "Linux (none) 2.6.28.9 #1 armv5tejl", { [`${E}.21317.1.5.1.0`]: 3, [`${E}.21317.1.5.2.0`]: 88 })).toMatchObject({ platform: "Supermicro BMC", osVersion: "3.88" });
    expect(await poll(`${E}.21317.1.3`, "ATEN PDU")).toMatchObject({ vendor: "ATEN", platform: "" });
  });

  it("leave ENTITY-MIB's model and serial number first", async () => {
    const agent = syntheticDevice({ sysName: "fw1", sysObjectId: `${E}.12356.101.1.644`, sysDescr: "", interfaces: [], model: "FGT_60F", serial: "FGT60F0000000002" });
    agent.values.set(`${E}.12356.100.1.1.1.0`, Buffer.from("FGT60F0000000001"));
    expect(await collectDevice(clientOf(agent), "192.0.2.10")).toMatchObject({ model: "FGT_60F", serial: "FGT60F0000000002" });
  });

  it("leave out placeholder serial numbers, by which two devices would look like one", () => {
    for (const text of ["", "0", "0000000000", "N/A", "NA", "None", "Not Specified", "To be filled by O.E.M.", "System MAC: 02-00-00-00-00-01", "Default string", "xxxxxxxx", "123456789"]) expect(realSerial(text)).toBe("");
    for (const text of ["FGT60F0000000001", "S01234567890123", "0000A000000A"]) expect(realSerial(text)).toBe(text);
  });

  it("may be refused or stay silent: the device is read in full without them, and one that went quiet is noticed", async () => {
    const main = clientOf(agentOf(`${E}.12356.101.1.644`, "FortiGate-60F v7.2.6,build1575"));
    const isFact = (oids: string[]) => oids.some((oid) => oid.startsWith(`${E}.12356.`));
    for (const failure of [new SnmpTimeoutError(), new Error("RequestFailedError: TooBig")]) {
      const tracker = new ReadTracker({ ...main, get: async (oids) => (isFact(oids) ? Promise.reject(failure) : main.get(oids)) });
      const device = await collectDevice(tracker.wrap(), "192.0.2.10");
      expect(tracker.incomplete).toEqual([]);
      expect(device.vendorFacts).toBeUndefined();
      expect(identifyDevice(device)).toMatchObject({ platform: "FortiOS", osVersion: "7.2.6" });
    }
    let quiet = false;
    const tracker = new ReadTracker({ ...main, get: async (oids) => {
      quiet = quiet || isFact(oids);
      if (quiet) throw new SnmpTimeoutError();
      return main.get(oids);
    } });
    await collectDevice(tracker.wrap(), "192.0.2.10");
    expect(tracker.incomplete).toEqual(["the device"]);
  });
});

describe("a role stored by an earlier version", () => {
  it("is corrected when it came from the wrong identification, and otherwise kept", () => {
    const firewall = { platform: "Check Point Gaia", role: "firewall" };
    expect(roleToStore({ platform: "Linux", role: "server" }, firewall)).toBe("firewall");
    expect(roleToStore({ platform: "", role: "router" }, { platform: "FortiOS", role: "firewall" })).toBe("firewall");
    expect(roleToStore({ platform: "ArubaOS", role: "wireless" }, { platform: "HPE ProCurve", role: "switch" })).toBe("switch");
    expect(roleToStore({ platform: "Linux", role: "core" }, firewall)).toBe("core");
    expect(roleToStore({ platform: "", role: "server" }, firewall)).toBe("server");
    expect(roleToStore({ platform: "Check Point Gaia", role: "server" }, firewall)).toBe("server");
    expect(roleToStore({ platform: "Linux", role: "" }, firewall)).toBe("firewall");
    expect(roleToStore({ platform: "Linux", role: "server" }, { platform: "", role: "router" })).toBe("server");
    // Neither Cisco platform gives a role: a switch that also routes stays the switch someone made it (#291).
    expect(roleToStore({ platform: "Cisco IOS", role: "switch" }, { platform: "Cisco IOS-XE", role: "router" })).toBe("switch");
    // IOS-XE gives one on a Catalyst 9800 alone, which is a wireless controller (#295).
    expect(roleToStore({ platform: "Cisco IOS", role: "router" }, { platform: "Cisco IOS-XE", role: "wireless" })).toBe("wireless");
    expect(roleToStore({ platform: "Cisco IOS", role: "" }, { platform: "Cisco IOS-XE", role: "router" })).toBe("router");
  });

  it("changes at the next scan, and what an administrator sets after that stays", async () => {
    const agents = { "192.0.2.10": agentOf(NET_SNMP, "Linux UBNT 4.4.153 #0 mips") };
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ name: "Lab", kind: "snmp_v2c", secrets: { secret: agents["192.0.2.10"].community } });
    const network = await admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.10", snmpCredentialIds: [snmp.body.credential.id] });
    const scan = async () => {
      await admin.post(`/api/networks/${network.body.network.id}/scan`).send();
      await test!.ctx.discovery.idle();
      return (await admin.get("/api/devices")).body.items[0] as { id: number; vendor: string; platform: string; role: string };
    };
    const { id } = await scan();
    test.ctx.db.run("UPDATE devices SET vendor = 'Net-SNMP', platform = 'Linux', role = 'server' WHERE id = ?", [id]);
    expect(await scan()).toMatchObject({ id, vendor: "Ubiquiti", platform: "UniFi", role: "switch" });
    await admin.patch(`/api/devices/${id}`).send({ role: "server" });
    expect(await scan()).toMatchObject({ id, role: "server" });
  });
});

