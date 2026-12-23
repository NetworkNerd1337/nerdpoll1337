import { describe, expect, it } from "vitest";
import { ApiError } from "../src/lib/api";
import { codeStepEnded, keepSignInNotice, recoveryWarning, takeSignInNotice } from "../src/lib/signIn";

function memory() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

describe("the sign-in code step", () => {
  it("asks for the password again only when the sign-in is over", () => {
    expect(codeStepEnded(new ApiError("The sign-in expired. Enter your username and password again.", 401, "unauthorized"))).toBe(true);
    expect(codeStepEnded(new ApiError("Too many wrong codes. Enter your username and password again.", 401, "unauthorized"))).toBe(true);
  });

  it("keeps the code step when the address is rate limited, though the message says try again", () => {
    expect(codeStepEnded(new ApiError("Too many attempts. Wait a minute and try again.", 429, "rate_limited"))).toBe(false);
  });

  it("keeps the code step after a wrong code or a network failure", () => {
    expect(codeStepEnded(new ApiError("That code did not work. Try the current code from your authenticator app.", 401, "mfa_required"))).toBe(false);
    expect(codeStepEnded(new Error("Failed to fetch"))).toBe(false);
  });
});

describe("the recovery code warning", () => {
  it("warns at three codes or fewer", () => {
    expect(recoveryWarning(4)).toBe("");
    expect(recoveryWarning(3)).toBe("You have 3 recovery codes left. Your profile says how to get a new set.");
    expect(recoveryWarning(1)).toBe("You have 1 recovery code left. Your profile says how to get a new set.");
    expect(recoveryWarning(0)).toBe("You have no recovery codes left. Your profile says how to get a new set.");
  });

  it("is kept for the page after sign-in and shown once", () => {
    const store = memory();
    keepSignInNotice(recoveryWarning(2), store);
    expect(takeSignInNotice(store)).toBe("You have 2 recovery codes left. Your profile says how to get a new set.");
    expect(takeSignInNotice(store)).toBe("");
  });

  it("keeps nothing when there are enough codes, and clears an old warning", () => {
    const store = memory();
    keepSignInNotice("old", store);
    keepSignInNotice(recoveryWarning(8), store);
    expect(takeSignInNotice(store)).toBe("");
  });
});
