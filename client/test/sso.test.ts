// Single sign-on (#135): the sentence the sign-in page shows for each refusal the server sends, and who the card says gets in.
import { describe, expect, it } from "vitest";
import { accessSummary } from "../src/components/SsoCard";
import { SSO_REFUSALS } from "../src/pages/Landing";

describe("single sign-on (#135)", () => {
  it("has a sentence for every refusal the callback sends", () => {
    // The codes in server/src/auth/oidcRoutes.ts (SsoRefusal) and docs/api.md.
    for (const code of ["off", "expired", "provider", "unavailable", "failed", "no_access", "disabled", "conflict"]) {
      expect(SSO_REFUSALS[code], code).toMatch(/^[A-Z].*\.$/);
    }
  });

  it("says who gets in", () => {
    expect(accessSummary({ adminGroups: "ops-admins", operatorGroups: "", viewerGroups: "ops\nnoc", defaultRole: "none" })).toBe("1 administrator group and 2 viewer groups; no one else");
    expect(accessSummary({ adminGroups: "", operatorGroups: "", viewerGroups: "ops", defaultRole: "user" })).toBe("1 viewer group; everyone else as a viewer");
    expect(accessSummary({ adminGroups: "\n \n", operatorGroups: "", viewerGroups: "", defaultRole: "user" })).toBe("Everyone, as a viewer");
    expect(accessSummary({ adminGroups: "", operatorGroups: "", viewerGroups: "", defaultRole: "none" })).toBe("No one yet");
    expect(accessSummary({ adminGroups: "a", operatorGroups: "b\nc", viewerGroups: "d", defaultRole: "none" })).toBe("1 administrator group, 2 operator groups, and 1 viewer group; no one else");
  });
});
