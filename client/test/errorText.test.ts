// Errors in words for a person (#340): what a form shows of the API's answer.
import { describe, expect, it } from "vitest";
import { ApiError, errorText } from "../src/lib/api";
import { pageTitle } from "../src/lib/pageTitle";

const shown = (message: string, code = "invalid") => errorText(new ApiError(message, 400, code));

describe("errorText", () => {
  it("leaves out the API's name of a field when the sentence says what is wrong", () => {
    expect(shown("targets: 10.0.0.0/33 is not a valid IPv4 CIDR block.")).toBe("10.0.0.0/33 is not a valid IPv4 CIDR block.");
    expect(shown("snmpCredentialIds: Choose at least one SNMP credential.")).toBe("Choose at least one SNMP credential.");
    expect(shown("secrets.authKey: The authentication passphrase needs at least 8 characters.")).toBe("The authentication passphrase needs at least 8 characters.");
  });

  it("puts the field's label first when the sentence does not say which it is", () => {
    expect(shown("linkUrl: Enter a valid address.")).toBe("Address for links: Enter a valid address.");
    expect(shown("snmpTimeoutMs: Too small: expected number to be >=100")).toBe("Timeout (ms): Too small: expected number to be >=100");
    expect(shown("pollNodes.0: Invalid input: expected string, received null")).toBe("Poll nodes: Invalid input: expected string, received null");
    expect(shown("snmpCredentialIds: Invalid input: expected array")).toBe("SNMP credential IDs: Invalid input: expected array");
  });

  it("changes no other message", () => {
    expect(shown("That username is already taken.", "conflict")).toBe("That username is already taken.");
    expect(shown("NetBox: the token was refused.")).toBe("NetBox: the token was refused.");
    expect(errorText(new Error("targets: plain"))).toBe("targets: plain");
    expect(errorText("text")).toBe("text");
  });
});

it("names the page first in the browser's tab, as NerdGram does (#346)", () => {
  expect(pageTitle("Devices")).toBe("Devices · NerdPoll1337");
  expect(pageTitle("")).toBe("NerdPoll1337");
});
