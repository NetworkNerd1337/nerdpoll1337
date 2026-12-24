/**
 * Masking configurations (#134). A device's configuration holds its secrets: enable secrets and passwords,
 * users' secrets, SNMP communities and v3 keys, TACACS+ and RADIUS keys, IKE pre-shared keys, BGP and OSPF
 * authentication keys, NTP keys, Wi-Fi keys, private keys, and password hashes. maskConfig replaces each with
 * <masked> before any text leaves the server: the API, the page, a diff, and the hash that tells whether a
 * configuration changed all see only the masked text. The rules are by syntax, not by platform, so a rule
 * written for one platform also covers a lookalike; each platform's rules have a synthetic configuration in
 * configMask.test.ts.
 *
 * When unsure, mask: a rule that hides a word that was not secret costs a little reading, one that misses a
 * secret shows it.
 */

export const MASK = "<masked>";

type Rule = {
  /** On one line. Group 1 is kept before the secret; the secret is group `secret` (2 unless said); group `tail`, if any, is kept after it. */
  pattern: RegExp;
  secret?: number;
  tail?: number;
  /** Only on lines inside a block whose heading matches: a Cisco-style top-level line, or a FortiOS `config` path. */
  within?: RegExp;
  /** Only on lines that match. */
  only?: RegExp;
};

const TYPE = String.raw`(?:\d{1,2} )?`;
const CIPHER = String.raw`(?:irreversible-cipher |cipher |simple |plain |hash )?`;

/** Cisco IOS, IOS-XE, NX-OS, and Arista EOS. */
const CISCO: Rule[] = [
  { pattern: new RegExp(String.raw`^(\s*enable (?:secret|password)(?: level \d+)? ${TYPE})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*username \S+(?: \S+)*? (?:secret|password)(?: sha512| sha256)? ${TYPE})(\S+)`) },
  { pattern: /^(\s*snmp-server community )(\S+)/ },
  { pattern: /^(\s*snmp-server host \S+ (?:informs |traps )?(?:version (?:1|2c|3 (?:auth|noauth|priv)) )?)(\S+)/ },
  { pattern: /(\bauth (?:md5|sha\S*) )(\S+)/g, only: /^\s*snmp-server user /i },
  { pattern: /(\bpriv (?:(?:des|3des|aes\S*) )?(?:(?:128|192|256) )?)(\S+)/g, only: /^\s*snmp-server user /i },
  { pattern: new RegExp(String.raw`^(\s*(?:tacacs-server|radius-server)\b.*?\skey ${TYPE}${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s+key ${TYPE})(\S+)`), within: /^(?:tacacs server|radius server|aaa group server)\b/ },
  { pattern: new RegExp(String.raw`^(\s*crypto isakmp key ${TYPE})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*pre-shared-key (?:local |remote )?(?:address \S+(?: \S+)? key |hostname \S+ key )?${TYPE}${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*neighbor \S+ password ${TYPE})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*ip(?:v6)? ospf authentication-key ${TYPE})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*ip(?:v6)? ospf message-digest-key \d+ md5 ${TYPE})(\S+)`) },
  { pattern: /^(\s*ntp authentication-key \d+ (?:md5|sha1|sha256|cmac-aes-128) )(\S+)/ },
  { pattern: new RegExp(String.raw`^(\s*key-string ${TYPE})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*wpa-psk (?:ascii|hex) ${TYPE})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*password ${TYPE}${CIPHER})(\S+)`) },
];

/** Junos, as `show configuration | display set` prints it. */
const JUNOS: Rule[] = [
  { pattern: /^(\s*set snmp community )(\S+)/ },
  {
    pattern: new RegExp(
      // Junos prints a secret quoted, or as a $9$ or crypt string: a bare word after these is a key ID or a keyword.
      String.raw`( (?:encrypted-password|authentication-key|authentication-password|privacy-key|privacy-password|secret|ascii-text|hexadecimal|simple-password|key|value) )("[^"]*"|\$\S+)`,
      "g",
    ),
    only: /^\s*set /,
  },
];

/** Huawei VRP and H3C Comware. */
const VRP: Rule[] = [
  { pattern: new RegExp(String.raw`^(\s*local-user \S+ password ${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*super password (?:level \d+ )?${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*snmp-agent community (?:read |write )?${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`(\b(?:authentication-mode|privacy-mode) \S+ ${CIPHER})(\S+)`, "g"), only: /^\s*snmp-agent usm-user /i },
  { pattern: new RegExp(String.raw`^(\s*(?:hwtacacs-server|radius-server) shared-key ${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*key (?:authentication|accounting|authorization) ${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*peer \S+ password ${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*(?:ospf )?authentication-mode (?:md5|hmac-md5|hmac-sha256|simple) (?:\d+ )?${CIPHER})(\S+)`) },
  { pattern: new RegExp(String.raw`^(\s*ntp-service authentication-keyid \d+ authentication-mode \S+ ${CIPHER})(\S+)`) },
];

/** FortiOS, as `show` prints it. */
const FORTIOS: Rule[] = [
  {
    pattern:
      /^(\s*set (?:password|passwd|psksecret|secret|key|passphrase|auth-pwd|priv-pwd|md5-key|authentication-key|auth-password|private-key|sslvpn-psk|wpa-passphrase|admin-password|server-key|keyword|ppk-secret|shared-secret)\s+)(ENC \S+|"[^"]*"|\S+)/,
  },
  { pattern: /^(\s*set name )(\S+)/, within: /config system snmp community\b/ },
];

/** PAN-OS, as XML or in its brace format. */
const PANOS: Rule[] = [
  {
    pattern: /(<(phash|password|key|secret|authpwd|privpwd|community|private-key|passphrase|community-string|snmp-community-string|auth-password|priv-password|shared-secret)>)([^<]*)(<\/\2>)/g,
    secret: 3,
    tail: 4,
  },
  { pattern: /^(\s*(?:phash|password|key|secret|authpwd|privpwd|community|private-key|passphrase|community-string|snmp-community-string|auth-password|priv-password|shared-secret) )("[^"]*"|[^;\s]+)(;)\s*$/, tail: 3 },
];

/** RouterOS, as `/export terse` prints it. */
const ROUTEROS: Rule[] = [
  {
    pattern:
      /( (?:secret|password|passphrase|pre-shared-key|wpa-pre-shared-key|wpa2-pre-shared-key|authentication-password|encryption-password|auth-key|key|tcp-md5-key|md5-key|private-key-passphrase|psk)=)("(?:[^"\\]|\\.)*"|\S+)/g,
    only: /^\//,
  },
  { pattern: /( name=)("(?:[^"\\]|\\.)*"|\S+)/g, only: /^\/snmp community /i },
];

// PAN-OS first: its brace format's `password x;` keeps the semicolon.
const LINE_RULES: Rule[] = [...PANOS, ...CISCO, ...JUNOS, ...VRP, ...FORTIOS, ...ROUTEROS];

/** Hashes and ciphertexts in any configuration: crypt `$1$`, `$5$`, `$6$`, `$8$`, Junos `$9$`, VRP `%^%#…%^%#`, H3C `$c$3$`. */
const TOKENS = [/\$(?:1|5|6|8|9|1c|c\$3|y)\$[^\s"'<;]*/g, /%\^%#.*?%\^%#/g, /%@%@.*?%@%@/g, /%\$%\$.*?%\$%\$/g];

/** A private key, across the lines it spans. */
const PRIVATE_KEY = /-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?-----END \1PRIVATE KEY-----/g;

function apply(line: string, rule: Rule, count: () => void): string {
  return line.replace(rule.pattern, (match: string, ...args: unknown[]) => {
    // The arguments after the groups are the offset and the whole line.
    const groups = args.slice(0, -2) as (string | undefined)[];
    const secret = groups[(rule.secret ?? 2) - 1] ?? "";
    if (!secret || secret.includes(MASK)) return match;
    count();
    return `${groups[0] ?? ""}${MASK}${rule.tail ? (groups[rule.tail - 1] ?? "") : ""}`;
  });
}

/** A configuration with its secrets replaced by <masked>, and how many were. */
export function maskConfig(text: string): { text: string; masked: number } {
  let masked = 0;
  const count = () => {
    masked += 1;
  };
  let out = text.replace(PRIVATE_KEY, (match: string, kind: string) => {
    if (match.split("\n").length === 3 && match.includes(`\n${MASK}\n`)) return match;
    count();
    return `-----BEGIN ${kind}PRIVATE KEY-----\n${MASK}\n-----END ${kind}PRIVATE KEY-----`;
  });
  let topLevel = "";
  const fortiPath: string[] = [];
  out = out
    .split(/\r?\n/)
    .map((raw) => {
      let line = raw;
      if (/^\S/.test(line)) topLevel = line.trim();
      const config = /^\s*config (.+?)\s*$/.exec(line);
      if (config?.[1]) fortiPath.push(config[1]);
      else if (/^\s*end\s*$/.test(line)) fortiPath.pop();
      const context = [topLevel, fortiPath.length > 0 ? `config ${fortiPath.join(" ")}` : ""].join("\n");
      for (const rule of LINE_RULES) {
        if (rule.only && !rule.only.test(line)) continue;
        if (rule.within && !context.split("\n").some((heading) => rule.within!.test(heading))) continue;
        line = apply(line, rule, count);
      }
      for (const token of TOKENS) {
        line = line.replace(token, (match) => {
          count();
          return match.startsWith('"') ? `"${MASK}"` : MASK;
        });
      }
      return line;
    })
    .join("\n");
  return { text: out, masked };
}
