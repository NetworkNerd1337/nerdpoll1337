// Writes server/src/mibs/models.ts: the model names NerdPoll knows by sysObjectID without an imported MIB (#291).
//
//   node scripts/build-model-names.mjs <folder with MIB files> [<another folder>]
//
// It reads the vendors' product MIBs from folders you have, such as a clone of github.com/netdisco/netdisco-mibs, and
// keeps two facts of each model: its number and its name. Never commit the MIB files themselves. Of two copies of a
// module it takes the newer one. A module it does not find stops it, so that no vendor drops out unnoticed.
//
// The names in a MIB cannot hold a hyphen or a space where the vendor writes one: N9KC93180YCFX3 is N9K-C93180YC-FX3.
// The rules below put those back. They never change a letter or a digit of a model number: check() makes sure.
// Read the difference before you commit it. Node built-ins only.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "server", "src", "mibs", "models.ts");
const E = "1.3.6.1.4.1";

const squeeze = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Each list: the module, the object its models are under, that object's number, and how a model is named from its
 * object's name, the comment after it, and its DESCRIPTION. An empty name leaves the model out.
 */
const LISTS = [
  { vendor: "Cisco Catalyst, routers, firewalls, and more", module: "CISCO-PRODUCTS-MIB", under: "ciscoProducts", oid: `${E}.9.1`, name: cisco },
  { vendor: "Cisco Nexus, MDS, and UCS", module: "CISCO-ENTITY-VENDORTYPE-OID-MIB", under: "cevChassis", oid: `${E}.9.12.3.1.3`, name: (object, comment) => cisco(object.replace(/^cevchassis(?:Cisco|Mds(?=DS))?/i, ""), comment) },
  { vendor: "Juniper", module: "JUNIPER-CHASSIS-DEFINES-MIB", under: "jnxProductName", oid: `${E}.2636.1.1.1.2`, name: juniper },
  { vendor: "Juniper, models of a series", module: "JUNIPER-CHASSIS-DEFINES-MIB", under: "jnxProductVariation", oid: `${E}.2636.1.1.1.4`, name: juniper, deep: true },
  { vendor: "HPE and Aruba switches (ArubaOS-Switch, ProCurve)", module: "HP-ICF-OID", under: "hpEtherSwitch", oid: `${E}.11.2.3.7.11`, name: hpe },
  { vendor: "HPE and Aruba stacks", module: "HP-ICF-OID", under: "hpicfStacks", oid: `${E}.11.2.3.7.8.5`, name: (object) => (/(\d{4}[MR]?)$/.exec(object)?.[1] ?? "").replace(/$/, " stack").replace(/^ stack$/, "") },
  { vendor: "HPE Aruba Networking CX", module: "ARUBAWIRED-NETWORKING-OID", under: "wndDeviceIds", oid: `${E}.47196.4.1.1.1`, name: hpe },
  { vendor: "Aruba controllers", module: "ARUBA-MIB", under: "switchProducts", oid: `${E}.14823.1.1`, name: (object) => (/^a(\d{3,4}\w*(?:-\w+)?)$/.exec(object)?.[1] ?? /^s\d{4}-\w+$/.exec(object)?.[0] ?? "").toUpperCase() },
  { vendor: "Aruba access points", module: "ARUBA-MIB", under: "apProducts", oid: `${E}.14823.1.2`, name: (object) => object.replace(/^(r?ap)(\d.*)$/, (_, kind, rest) => `${kind}-${rest}`.toUpperCase()).replace(/^(?!R?AP-).*$/, "") },
  { vendor: "Fortinet", module: "FORTINET-FORTIGATE-MIB", under: "fgModel", oid: `${E}.12356.101.1`, name: fortinet },
  { vendor: "Palo Alto Networks", module: "PAN-PRODUCTS-MIB", under: "panProductsMibs", oid: `${E}.25461.2.3`, name: (object) => (/^pan(?:PA|M|WF|GP)-/.test(object) || object === "panPanorama" ? object.slice(3) : "") },
  { vendor: "Extreme Networks", module: "EXTREME-BASE-MIB", under: "extremeProduct", oid: `${E}.1916.2`, name: extreme },
];

/** Cisco objects that are no device: parts, and texts that stand for no one model. */
const CISCO_PARTS = /Pwr|Power|Fan(?!g)|SSD|Unknown|Generic|Adapter|Wallander|RouteSwitch|Msfc|Rsfc|^(?:XFP|Q?SFP|G?R?HWIC|GRWIC|Nme?\d|NmeX)/i;

function cisco(object, comment = "") {
  let name = object.replace(/^cisco(?=.)/i, "").replace(/^itp(?=.)/, "");
  if (!/\d/.test(name.replace(/K9$/i, "")) || CISCO_PARTS.test(name)) return "";
  // A firewall names its contexts and its software apart: the box is the same.
  name = name.replace(/^((?:Asa|ISA|Fpr|RA)\w*?\d+\w*?)(?:sy|sc|td)$/i, "$1");
  if (/^Fpr\d/i.test(name)) return name.replace(/^Fpr(\d+)\w*$/i, "FPR-$1");
  if (/^Asa\d/i.test(name)) return name.replace(/^asa/i, "ASA");

  // A number that stands for a stack or a pair of switches, not for one model.
  const stack = /^(?:cat(?:alyst)?)?C?(\d[\dx]{3}[A-Z]{0,2}?)(?:Fixed(?:Switch)?)?(Stack|Virtual(?:Switch|Stack))$/i.exec(name);
  if (stack) return `Catalyst ${stack[1]} ${/virtual/i.test(stack[2]) ? "virtual switch" : "stack"}`;

  // Nexus, MDS, and the UCS fabric interconnects.
  const nexus = /^N(\d+)K(C?)(\d\w*)$/i.exec(name);
  if (nexus && nexus[2]) {
    const model = nexus[3].toUpperCase().replace(/IOS$/, "");
    const split = /^(\d+[A-Z]+\d?)((?:FX|GX|EX)\w*)$/.exec(model) ?? /^(\d+[A-Z]+?)(1GE|10G[EXT]?|40G[ESX]|40GEOE|16G|OE)$/.exec(model) ?? /^(\d+[PT]X|3264C)(E)$/.exec(model) ?? /^(600[14])(\d\d\w)$/.exec(model);
    const [head, tail] = split ? [split[1], split[2].replace(/^(EX|FX)(24)$/, "$1-$2").replace(/(?<=G[EX])OE$/, "-OE")] : [model, ""];
    return `N${nexus[1]}K-C${head}${tail ? `-${tail}` : ""}`;
  }
  const mds = /^DS([CX])(\d{4}[A-Z]?)(\d\d)?(K9)?$/i.exec(name);
  if (mds) return `DS-${mds[1]}${mds[2].toUpperCase()}${mds[3] ? `-${mds[3]}` : ""}${mds[4] ? "-K9" : ""}`;
  const fabric = /^UCSFI(M?)(\d\w+)$/.exec(name);
  if (fabric) return `UCS-FI-${fabric[1] ? "M-" : ""}${fabric[2]}`;

  // What the comment writes with its hyphens is the vendor's own spelling.
  const wanted = squeeze(name);
  const short = wanted.replace(/k9$/, "");
  const spelled = (comment.match(/[A-Za-z0-9][\w+/-]*[A-Za-z0-9+]/g) ?? []).find((word) => /[A-Z]/.test(word) && word !== object && [wanted, short, `c${wanted}`, `c${short}`, `ws${wanted}`, `wsc${wanted.replace(/^cat(?:alyst)?/, "")}`].includes(squeeze(word)));
  if (spelled) return spelled.replace(/^(WS-)?c(?=\d)/, (_, ws = "") => `${ws}C`);

  // Catalyst switches with the family first and the ports after it.
  const fixed = /^(?:cat(?:alyst)?)?(WS)?-?C?(2[39]\d\d|3[5-8]\d\d)([A-Za-z]*?)(8|12|16|24|32|48)(\w*)$/i.exec(name);
  if (fixed && (/^cat|^WS/i.test(name) || /^C?3[68]50/.test(name))) {
    const [, ws, family, series, ports, rest] = fixed;
    const image = ws ? /^(.+?)(LL|L|S|I|E)$/.exec(rest) : null;
    const kind = image && !(/^(?:T|P|FP|LP)$/i.test(image[1]) && !/[a-z]/.test(rest)) ? `${image[1]}-${image[2]}` : rest;
    return `${ws ? "WS-C" : "Catalyst "}${family}${series.toUpperCase().replace(/^LSM$/, "L-SM")}-${ports}${kind.toUpperCase()}`;
  }
  const uplinks = /^(?:cat|C)(9[23]00L|1[023]00(?:FE)?)(\d{1,2}[A-Z]+?)(E?)([24][GQXY])(L?)$/i.exec(name) ?? /^(?:cat|C)(9200CX)(\d{1,2}[A-Z]+)()(2\w+)()$/i.exec(name);
  if (uplinks) return ["C" + uplinks[1], uplinks[2], uplinks[3], uplinks[4], uplinks[5]].filter(Boolean).join("-").toUpperCase();
  const nine = /^(?:cat|C)(9[2-6]00[LXH]?)(\d{1,2}[A-Z]\w*)$/i.exec(name);
  if (nine) return `C${nine[1]}-${nine[2]}`.toUpperCase();
  const edge = /^C(8[235]00L?)(\dN(?:\dS)?|)(\d\w*)$/.exec(name);
  if (edge) return ["C" + edge[1], edge[2], edge[3]].filter(Boolean).join("-");
  const branch = /^C(1[01]\d\d|9[25]\d)(X?)(\d[PT]\w*)$/i.exec(name);
  if (branch) return `C${branch[1]}${branch[2]}-${branch[3]}`.toUpperCase();
  const wlc = /^C9800(L?)(CL|[CF]|40|80)(K9)$/.exec(name);
  if (wlc) return ["C9800", ...wlc.slice(1)].filter(Boolean).join("-");

  const industrial = /^IE(\d{4}[UH]?)(\d{1,2}[A-Z]\w*)$/.exec(name);
  if (industrial) return `IE-${industrial[1]}-${industrial[2]}`;
  const metro = /^ASR920(\d\d?)([CS]Z)(\w*)$/.exec(name);
  if (metro) return ["ASR-920", metro[1] + metro[2], metro[3]].filter(Boolean).join("-");
  const express = /^cat(?:alysts?)?Express(5\d0G?)(\d+\w*)$/.exec(name);
  if (express) return `Catalyst Express ${express[1]}-${express[2]}`;

  const router = /^(8\d{3})(\d+F?H\w*)$/.exec(name);
  if (router) return `${router[1]}-${router[2]}`;
  const others = /^IE(9320)stack$/.exec(name);
  if (others) return `IE-${others[1]} stack`;
  const plain = /^cat(?:alyst)?(?=\d)/i;
  if (plain.test(name)) return name.replace(plain, "Catalyst ");
  return name
    .replace(/^cat(?:alyst)?(?=Ws)/i, "")
    .replace(/^wsc(?=\d)/i, "WS-C")
    .replace(/^wscbs(?=\d)/i, "WS-CBS")
    .replace(/^AIR(AP|CT|BR|LAP)(?=\d)/i, (_, kind) => `AIR-${kind.toUpperCase()}`)
    .replace(/^Me(?=\d)/, "ME")
    .replace(/^Nexus(?=\d)/, "Nexus ")
    .replace(/^(\d{4})Wlc$/i, "$1 WLC")
    .replace(/(?<=\w)K9$/i, "-K9");
}

/** Other companies' names for Juniper's boxes, and names of a whole series. */
const JUNIPER_VAGUE = /^(?:IBM|DELL)|Series$|^(?:EXXRE|ACX7KSwitch|JNP10001|OCP\w*|AS\w*|UFI\w*|QFXC\w*|NFXWhiteBox1)$/i;
/** The boxes whose sysDescr has both names, such as `JNP204 [MX204]`. */
const JUNIPER_ALSO = { JNP204: "MX204", JNP10003: "MX10003" };

function juniper(object) {
  const name = object.replace(/^jnxProduct(?:Name|Variation)?/, "").replace(/port$/, "");
  if (!/\d/.test(name) || JUNIPER_VAGUE.test(name)) return "";
  if (JUNIPER_ALSO[name]) return JUNIPER_ALSO[name];
  const ports = /^([A-Z]+\d+)(C?)port([FH]?)(\d\w*)$/.exec(name);
  if (ports) return ports.slice(1).filter(Boolean).join("-");
  // QFX510048S6Q: the box, then groups of ports. A last F, I, or S says what the box does in a fabric.
  const box = /^(QFX|PTX|ACX|EX)(1000[123]|4650|5\d\d[015]E?|71\d\d|3[56]00)(\d+[A-Za-z]\w*)$/.exec(name);
  if (box) return [box[1] + box[2], ...box[3].replace(/(Q)[FIS]$/, "$1").toUpperCase().match(/\d+[A-Z]+/g)].join("-");
  return name.replace(/^(QFX\d+)[sI]$/, "$1").replace(/^(NFX\d+)(ATT)?(\w+)$/, (_, series, att, rest) => [series, att, rest].filter(Boolean).join("-"));
}

/** HPE's descriptions name a switch by its product number and its model: `J9775A HP 2530-48G Switch.` */
function hpe(object, comment, description) {
  const text = description.replace(/\s+/g, " ").replace(/^.*identifier for (?:thes? )?/i, "");
  // Some leave the product number to the object's name: arubaWiredSwitchJL658A, "Aruba 6300M 24SFP+/4SFP56 Swch."
  const part = /^arubaWiredSwitch([A-Z][A-Z\d]{4}[A-Z])$/.exec(object)?.[1];
  const found = /^(?:HPE? )?([A-Z][A-Z\d]{4,5}) (.+?)\s*\.?\s*$/.exec(part && !text.includes(part) ? `${part} ${text}` : text);
  if (!found || !/\d/.test(found[1]) || !/\d/.test(found[2])) return "";
  const model = found[2]
    .replace(/^(?:(?:HPE?|A?NW|Aruba|Networking|ProCurve|Switch) )+/i, "")
    .replace(/[ ,]*(?:\b(?:chassis|switch|swch|sw|bundle|bdl))+(?: chassis)?\s*\.?$/i, "")
    .replace(/ (?:chassis|switch|Field Replacement Unit)$/i, "")
    // `8325 8325-48Y8C`
    .replace(/^(\w+) (?=\1-)/, "");
  // A list of ports in words says no more than the family does.
  return `${found[1]} ${/ and |, /.test(model) || model.length > 44 ? model.split(" ")[0] : model}`;
}

/** Fortinet's own spellings that its object names shorten: seen in ENTITY-MIB as FGT_50G_5G and FGR_60F_3G4G. */
const FORTINET_ALSO = { fg50G5: "FortiGate-50G-5G", fg51G5: "FortiGate-51G-5G", fw50G5: "FortiWiFi-50G-5G", fw51G5: "FortiWiFi-51G-5G", fgt140EP: "FortiGate-140E-POE", fgt3HD: "FortiGate-300D" };
const FORTINET_KIND = { fgt: "FortiGate", fg: "FortiGate", fwf: "FortiWiFi", fw: "FortiWiFi", fgr: "FortiGateRugged", ffw: "FortiFirewall" };

function fortinet(object) {
  if (FORTINET_ALSO[object]) return FORTINET_ALSO[object];
  if (/^(?:ffwVM|ffv)/.test(object)) return "FortiFirewall-VM64";
  if (/^fg(?:tVM|tARM|v)/i.test(object)) return "FortiGate-VM64";
  const found = /^(fgt|fgr|fwf|ffw|fg|fw)(\d+)([A-Za-z])(\w*)$/.exec(object);
  if (!found) return "";
  const [, kind, number, generation, rest] = found;
  const more = { "": "", I: "-3G4G", POE: "-POE", BP: "-BP", EBP: "-BP", DSL: "-DSL", J: "J", V: "V", F: "F", T: "T", 1: "1" }[rest];
  return more === undefined ? "" : `${FORTINET_KIND[kind]}-${number}${generation.toUpperCase()}${more}`;
}

/** Extreme writes each newer box's name in a comment. */
function extreme(object, comment, description, body) {
  const named = /--[ \t]*Name[ \t]+"([^"\r\n]+)"?/.exec(body)?.[1];
  const name = named ?? object.replace(/^extreme(?=.)/, "");
  if (!/\d/.test(name) || /^(?:vm386|xtreme|SnVirtual|aviat)/i.test(name)) return "";
  const stack = /^(?:extreme)?(?:SwitchEngine|FabricEngine|summit|Summit)?-?([Xx]?\d\w*?)-?[Ss]tack$/.exec(name);
  if (stack) return `${stack[1].toUpperCase()} stack`;
  // The same box runs either system, and its number says which: the system is no part of the model.
  if (named) return named.replace(/[- ](?:EXOS|VOSS|SwitchEngine|FabricEngine|SLXOS)$/i, "");
  return name.replace(/^summit(?=.)/, "Summit ").replace(/^blackDiamond|^bd(?=[x\d])/, "BlackDiamond ").replace(/^isw/, "ISW").replace(/^alpine/, "Alpine ").replace(/^altitude/, "Altitude ").replace(/^(x\d{3})/, (series) => series.toUpperCase());
}

// Reading the files. Not the server's own reader: that one passes over the comments and descriptions used here.
function filesUnder(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === ".git" || entry.isSymbolicLink()) return [];
    const path = join(folder, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

function modulesIn(folders) {
  const wanted = new Set(LISTS.map((list) => list.module));
  const found = new Map();
  for (const path of folders.flatMap(filesUnder)) {
    const source = readFileSync(path, "latin1");
    const name = /^\s*([A-Z][\w-]*)\s+DEFINITIONS\s*::=\s*BEGIN/m.exec(source)?.[1];
    if (!name || !wanted.has(name)) continue;
    const updated = /LAST-UPDATED\s+"(\d+)Z?"/.exec(source)?.[1] ?? "";
    const objects = source.split("::=").length;
    const other = found.get(name);
    if (!other || updated > other.updated || (updated === other.updated && objects > other.objects)) found.set(name, { path, source, updated, objects });
  }
  const missing = [...wanted].filter((name) => !found.has(name));
  if (missing.length > 0) throw new Error(`No file has ${missing.join(", ")}.`);
  return found;
}

const DEFINED = /^[ \t]*([A-Za-z][\w-]*)\s+(?:OBJECT IDENTIFIER|OBJECT-IDENTITY((?:(?!::=)[\s\S])*?))\s*::=\s*\{\s*([A-Za-z][\w-]*)\s+(\d+)\s*\}[ \t]*(?:--[ \t]*([^\r\n]*))?/gm;

/** The objects under one, as {number, object, comment, description, body}, and with `deep` those under them. */
function objectsUnder(source, under, deep) {
  const all = [...source.matchAll(DEFINED)].map(([, object, body = "", parent, number, comment = ""]) => ({ object, parent, number, comment, body, description: /DESCRIPTION\s*"([^"]*)"/.exec(body)?.[1] ?? "" }));
  const direct = all.filter((item) => item.parent === under);
  if (!deep) return direct;
  const first = new Map(direct.map((item) => [item.object, item.number]));
  return all.filter((item) => first.has(item.parent)).map((item) => ({ ...item, number: `${first.get(item.parent)}.${item.number}` }));
}

/** Words the rules put in front of a model number or after it. */
const ADDED = /^(?:Catalyst Express|Catalyst|Nexus|Summit|BlackDiamond|Alpine|Altitude|WS|Forti[A-Z]\w+)[ -]|^FPR-| (?:virtual switch|stack)$|-3G4G$/g;

/** What is left of a name has the letters and digits of the vendor's object, comment, or description, in their order. */
function check(list, item, name) {
  if (/^FortiGate-VM64$|^FortiFirewall-VM64$/.test(name) || Object.values({ ...FORTINET_ALSO, ...JUNIPER_ALSO }).includes(name)) return;
  const said = squeeze(`${item.object.replace(/(?<=\d|C)port(?=[FH]?\d)/, "")} ${item.comment} ${item.description} ${item.body}`);
  for (const word of name.replace(ADDED, "").split(" ")) {
    const wanted = squeeze(word);
    // An object may leave out the C of C9300.
    if (!said.includes(wanted) && !said.includes(wanted.replace(/^c(?=\d)/, ""))) wrong.push(`${list.module}: ${item.object} became ${name}`);
  }
}

const folders = process.argv.slice(2);
if (folders.length === 0) {
  console.error("Usage: node scripts/build-model-names.mjs <folder with MIB files> [<another folder>]");
  process.exit(1);
}
const modules = modulesIn(folders);
let total = 0;
const wrong = [];
const lists = LISTS.map((list) => {
  const models = new Map();
  for (const item of objectsUnder(modules.get(list.module).source, list.under, list.deep)) {
    const name = list.name(item.object, item.comment, item.description, item.body).trim();
    if (!name) continue;
    if (!/^[\w+][\w +./()-]*$/.test(name) || name.length > 60) wrong.push(`${list.module}: ${item.object} became ${name}`);
    check(list, item, name);
    models.set(item.number, name);
  }
  if (models.size === 0) throw new Error(`${list.module} has no model under ${list.under}.`);
  total += models.size;
  const lines = [...models].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([number, name]) => `${number} ${name}`);
  const updated = modules.get(list.module).updated.slice(0, 8).replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");
  return `  // ${list.vendor}: ${list.module}${updated ? `, ${updated}` : ""}.\n  "${list.oid}": \`\n${lines.join("\n")}\n\`,\n`;
});
if (wrong.length > 0) throw new Error(`These names are not the vendor's:\n${wrong.join("\n")}`);
writeFileSync(
  OUT,
  `/**
 * The models NerdPoll knows by sysObjectID without an imported MIB (#291). Facts only: a number and a name, never a
 * vendor's MIB file. scripts/build-model-names.mjs writes this file. Do not edit it by hand.
 *
 * Each list is what comes after the sysObjectID in front of it, and the model's name, a line each.
 */
const LISTS: Record<string, string> = {
${lists.join("")}};

const MODELS = new Map(
  Object.entries(LISTS).flatMap(([under, lines]) =>
    lines
      .trim()
      .split("\\n")
      .map((line): [string, string] => {
        const space = line.indexOf(" ");
        return [\`\${under}.\${line.slice(0, space)}\`, line.slice(space + 1)];
      }),
  ),
);

/** The model with exactly this sysObjectID, or "" when NerdPoll does not know it. */
export function modelNamed(sysObjectId: string): string {
  return MODELS.get(sysObjectId.trim().replace(/^\\./, "")) ?? "";
}
`,
);
console.log(`${total} models in ${LISTS.length} lists.`);
