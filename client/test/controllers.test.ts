import { describe, expect, it } from "vitest";
import products from "../../server/src/controllers/products.ts?raw";
import { CONTROLLER_KINDS, CONTROLLERS, hostIn, inSentence, isController, REGIONS } from "../src/lib/controllers";
import { KIND_LABEL } from "../src/lib/format";

describe("the controllers' forms (#305)", () => {
  it("have the products and the regions the server takes", () => {
    const kinds: string[] | null = /CONTROLLER_KINDS = \[([^\]]+)\]/.exec(products)![1]!.match(/\w+/g);
    expect(CONTROLLER_KINDS).toEqual(kinds);
    const hosts = [.../^ {2}(\w+): \[([^\]]+)\]/gm[Symbol.matchAll](products.slice(products.indexOf("REGION_HOSTS = {")))].map((match) => [match[1], match[2]!.match(/[\w.-]+/g)]);
    expect(Object.entries(REGIONS).map(([kind, regions]) => [kind, regions.map((region) => hostIn(region.url))])).toEqual(hosts);
    for (const kind of CONTROLLER_KINDS) {
      const text = CONTROLLERS[kind];
      expect(KIND_LABEL[kind]).toBe(text.name);
      expect(products).toContain(`name: "${text.name}", scope: "${text.scope}"`);
      // An address of its own, or a region to choose.
      expect([!!text.address, !!text.region, !!REGIONS[kind]]).toEqual(text.address ? [true, false, false] : [false, true, true]);
      // The form of a network of devices has a field called Site, which no other label may hold.
      expect(text.option).not.toMatch(/site/i);
    }
  });

  it("name a secret as a sentence does", () => {
    expect(CONTROLLER_KINDS.map((kind) => inSentence(CONTROLLERS[kind].secret.label))).toEqual(["API key", "API key", "API token", "client secret", "password", "password", "token secret"]);
  });

  it("take no other kind for a controller", () => {
    expect(["unifi", "meraki", "devices", "aws", "toString", undefined].filter(isController)).toEqual(["unifi", "meraki"]);
  });
});
