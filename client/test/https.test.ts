import { describe, expect, it, vi } from "vitest";
import { addressOver, certificateFile, dismissExpiry, expiryText, expiryWarning, fileToBase64, guideFor, innerNames, isDismissed, KEYS, osOf, readNames, startNames, SYSTEMS, trustOwn, type GuideStep } from "../src/lib/https";
import guidePage from "../../docs/https.md?raw";
import type { HttpsExpiry, HttpsStatus } from "../src/lib/types";

const certificate = (over: Partial<NonNullable<HttpsStatus["certificate"]>> = {}) => ({ notAfter: "2027-06-15T12:00:00.000Z", daysLeft: 170, expiring: false, expired: false, ...over }) as NonNullable<HttpsStatus["certificate"]>;
const NAMES = ["nerdpoll.example.com", "192.0.2.10", "2001:db8::10", "localhost"];
const code = (steps: GuideStep[]) => steps.map((step) => step.code ?? "").join("\n");

describe("names for the certificate", () => {
  it("takes host names and addresses, also as they stand in an address bar", () => {
    expect(readNames("nerdpoll.example.com, 192.0.2.10;2001:db8::10 https://poller.example.com/settings  [2001:db8::11] *.example.com nerdpoll.example.com")).toEqual({
      names: ["nerdpoll.example.com", "192.0.2.10", "2001:db8::10", "poller.example.com", "2001:db8::11", "*.example.com"],
      bad: [],
    });
  });

  it("leaves out what is neither, so nothing a shell would read gets into a command", () => {
    const { names, bad } = readNames("$(id) `id` a\"b x;y 192.0.2.300 -rf ok.example.com");
    expect(names).toEqual(["x", "y", "ok.example.com"]);
    expect(bad).toEqual(["$(id)", "`id`", 'a"b', "192.0.2.300", "-rf"]);
  });

  it("starts with how this browser reached NerdPoll", () => {
    expect(startNames("nerdpoll.example.com")).toBe("nerdpoll.example.com, localhost, 127.0.0.1");
    expect(startNames("[2001:db8::10]")).toBe("2001:db8::10, localhost, 127.0.0.1");
    expect(startNames("localhost")).toBe("localhost, 127.0.0.1");
  });
});

describe("a signing request", () => {
  it("tells the names and addresses a public CA does not sign from the others", () => {
    const inner = ["localhost", "poller", "nerdpoll.local", "NerdPoll.Corp", "*.lan", "router.home.arpa", "10.0.0.1", "172.16.0.1", "172.31.0.1", "192.168.1.10", "127.0.0.1", "100.64.0.1", "169.254.1.1", "::1", "fd00::1", "fe80::1"];
    const outer = ["nerdpoll.example.com", "*.example.com", "local.example.com", "homelab.example.org", "172.32.0.1", "100.128.0.1", "192.0.2.10", "11.0.0.1", "2001:db8::10"];
    expect(innerNames([...inner, ...outer])).toEqual(inner);
  });
});

describe("the guide", () => {
  it("opens on the reader's system", () => {
    expect(osOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("macos");
    expect(osOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(osOf("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
  });

  it("puts every name in the certificate, addresses as addresses", () => {
    for (const os of ["macos", "linux"] as const) expect(code(guideFor(os, NAMES, "rsa-4096").make)).toContain("subjectAltName = DNS:nerdpoll.example.com,IP:192.0.2.10,IP:2001:db8::10,DNS:localhost");
    expect(code(guideFor("windows", NAMES, "rsa-4096").make)).toContain('"2.5.29.17={text}DNS=nerdpoll.example.com&IPAddress=192.0.2.10&IPAddress=2001:db8::10&DNS=localhost"');
  });

  it("names the certificate in the file, where LibreSSL on macOS reads it", () => {
    const openssl = code(guideFor("macos", NAMES, "rsa-4096").make);
    expect(openssl).toContain("[dn]\nCN = nerdpoll.example.com\n");
    expect(openssl).toContain("openssl req -new -key nerdpoll.key -config nerdpoll.cnf");
    expect(openssl).not.toContain("-subj");
  });

  it("uses the chosen key for the CA and the certificate", () => {
    const wanted = {
      "rsa-4096": ["openssl genrsa -out nerdpoll.key 4096", "-KeyAlgorithm RSA -KeyLength 4096"],
      "rsa-2048": ["openssl genrsa -out nerdpoll.key 2048", "-KeyAlgorithm RSA -KeyLength 2048"],
      "rsa-8192": ["openssl genrsa -out nerdpoll.key 8192", "-KeyAlgorithm RSA -KeyLength 8192"],
      "ec-256": ["openssl ecparam -name prime256v1 -genkey -noout -out nerdpoll.key", "-KeyAlgorithm ECDSA_nistP256 -CurveExport CurveName"],
      "ec-384": ["openssl ecparam -name secp384r1 -genkey -noout -out nerdpoll.key", "-KeyAlgorithm ECDSA_nistP384 -CurveExport CurveName"],
    };
    expect(KEYS[0]!.id).toBe("rsa-4096");
    for (const { id } of KEYS) {
      const openssl = code(guideFor("linux", NAMES, id).make);
      expect(openssl).toContain(wanted[id][0]);
      expect(openssl).toContain(wanted[id][0]!.replace("nerdpoll.key", "ca.key"));
      expect(code(guideFor("windows", NAMES, id).make).split(wanted[id][1]!)).toHaveLength(3);
      // Encrypting with the key itself is RSA's alone.
      expect(openssl.includes("keyEncipherment")).toBe(id.startsWith("rsa-"));
    }
  });

  it("shows the commands that docs/https.md has", () => {
    const page = guidePage
      .split("\n")
      .map((line: string) => line.replace(/^ {3}(?=\S| )/, ""))
      .join("\n");
    for (const { id } of SYSTEMS) {
      const { make, fetch, trust } = guideFor(id, ["nerdpoll.example.com", "192.0.2.10", "localhost", "127.0.0.1"], "rsa-4096");
      for (const step of [...make, ...fetch, ...trust]) if (step.code) expect(page, `${id}: ${step.title}`).toContain(step.code);
    }
  });
});

describe("the certificate in use", () => {
  it("says how long is left", () => {
    expect(expiryText(certificate())).toEqual({ label: expect.stringMatching(/2027, 170 days left$/), pill: "pill-ok" });
    expect(expiryText(certificate({ daysLeft: 1, expiring: true }))).toEqual({ label: expect.stringMatching(/, 1 day left$/), pill: "pill-warn" });
    expect(expiryText(certificate({ daysLeft: -2, expired: true })).label).toMatch(/^Expired .*2027$/);
  });
});

describe("the warning on the dashboard", () => {
  const expiry = (over: Partial<HttpsExpiry> = {}): HttpsExpiry => ({ checkedAt: "2027-04-20T08:00:00.000Z", notAfter: "2027-06-15T12:00:00.000Z", name: "nerdpoll.example.com", daysLeft: 56, expired: false, due: true, generated: false, autoRenew: false, ...over });

  it("says how many days are left and leads to what helps, and nothing while there are more than 60", () => {
    expect(expiryWarning(null)).toBeNull();
    expect(expiryWarning(expiry({ due: false, daysLeft: 61 }))).toBeNull();
    expect(expiryWarning(expiry())).toMatchObject({ title: "The HTTPS certificate expires in 56 days", action: "Replace certificate", expired: false });
    expect(expiryWarning(expiry({ daysLeft: 1 }))?.title).toContain("in 1 day");
    expect(expiryWarning(expiry({ daysLeft: 0 }))?.title).toContain("in less than a day");
    expect(expiryWarning(expiry({ generated: true }))).toMatchObject({ action: "Renew certificate", text: expect.not.stringContaining("by itself") });
    expect(expiryWarning(expiry({ generated: true, autoRenew: true }))?.text).toContain("could not renew it by itself");
    expect(expiryWarning(expiry({ expired: true, daysLeft: 0 }))).toMatchObject({ title: "The HTTPS certificate has expired", expired: true });
  });

  it("stays away once dismissed, until the server has looked again", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value) });
    expect(isDismissed(expiry())).toBe(false);
    dismissExpiry(expiry());
    expect(isDismissed(expiry())).toBe(true);
    expect(isDismissed(expiry({ checkedAt: "2027-04-21T08:00:10.000Z", daysLeft: 55 }))).toBe(false);
    // A browser that keeps nothing shows it again, and does not break.
    vi.stubGlobal("localStorage", undefined);
    expect(isDismissed(expiry())).toBe(false);
    expect(() => dismissExpiry(expiry())).not.toThrow();
    vi.unstubAllGlobals();
  });
});

describe("trusting a certificate NerdPoll made", () => {
  it("shows the commands docs/https.md has, for the file as it is downloaded", () => {
    for (const { id } of SYSTEMS) for (const step of trustOwn(id, "nerdpoll.example.com.crt")) if (step.code) expect(guidePage.replaceAll("\r", ""), step.title).toContain(step.code);
    expect(certificateFile("nerdpoll.example.com")).toBe("nerdpoll.example.com.crt");
    expect(certificateFile("2001:db8::10")).toBe("2001-db8-10.crt");
  });
});

it("keeps the port and the page when it moves to the other protocol", () => {
  expect(addressOver("https", { host: "nerdpoll.example.com:8790", pathname: "/devices", search: "?page=2", hash: "#x" })).toBe("https://nerdpoll.example.com:8790/devices?page=2#x");
});

it("sends a file's bytes unchanged, large ones too", async () => {
  const bytes = Uint8Array.from({ length: 70_000 }, (_, at) => at % 256);
  const sent = Uint8Array.from(atob(await fileToBase64(new Blob([bytes]))), (letter) => letter.charCodeAt(0));
  expect(sent).toEqual(bytes);
});
