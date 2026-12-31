// The page to go on to after signing in (#342).
import { afterEach, describe, expect, it } from "vitest";
import { forgetPage, rememberedPage, rememberPage } from "../src/lib/returnTo";

function memory(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  const kept = new Map<string, string>();
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value), removeItem: (key) => void kept.delete(key) };
}

afterEach(() => forgetPage(false, memory()));

describe("the page asked for before signing in", () => {
  it("is kept with its filters until it is opened", () => {
    const store = memory();
    rememberPage("/devices?search=core#top", store);
    expect(rememberedPage(store)).toBe("/devices?search=core#top");
    forgetPage(false, store);
    expect(rememberedPage(store)).toBe("");
  });

  it("is never another site's address, nor the sign-in page", () => {
    const store = memory();
    for (const path of ["//evil.example.com", "/\\evil.example.com", "https://evil.example.com", "/", ""]) {
      rememberPage(path, store);
      expect(rememberedPage(store), path).toBe("");
      store.setItem("nerdpoll.returnTo", path);
      expect(rememberedPage(store), path).toBe("");
    }
  });

  it("is not kept once someone signs out themselves", () => {
    const store = memory();
    rememberPage("/devices/1", store);
    forgetPage(true, store);
    rememberPage("/devices/1", store);
    expect(rememberedPage(store)).toBe("");
  });
});
