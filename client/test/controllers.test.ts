import { describe, expect, it } from "vitest";
import products from "../../server/src/controllers/products.ts?raw";
import { CONTROLLER_KINDS, CONTROLLERS, hostIn, isController, MERAKI_REGIONS } from "../src/lib/controllers";
import { KIND_LABEL } from "../src/lib/format";

describe("the controllers' forms (#305)", () => {
  it("have the products and the Meraki regions the server takes", () => {
    const kinds = /CONTROLLER_KINDS = \[([^\]]+)\]/.exec(products)![1]!.match(/\w+/g);
    expect(CONTROLLER_KINDS).toEqual(kinds);
    const hosts = /MERAKI_HOSTS = \[([^\]]+)\]/.exec(products)![1]!.match(/[\w.-]+/g);
    expect(MERAKI_REGIONS.map((region) => hostIn(region.url))).toEqual(hosts);
    for (const kind of CONTROLLER_KINDS) expect(KIND_LABEL[kind]).toBe(CONTROLLERS[kind].name);
  });

  it("take no other kind for a controller", () => {
    expect(["unifi", "meraki", "devices", "aws", "toString", undefined].filter(isController)).toEqual(["unifi", "meraki"]);
  });
});
