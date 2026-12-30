import type { AddressGap, Subnet, SubnetList } from "./types";

// The words of Subnets & VLANs (#274). What was not seen is never called free.

/** `12 of 254`, or `12` for IPv6, whose subnets have no end to count to. */
export function usedText({ used, usable }: Pick<Subnet, "used" | "usable">): string {
  return usable === null ? used.toLocaleString("en-US") : `${used.toLocaleString("en-US")} of ${usable.toLocaleString("en-US")}`;
}

/** `192.0.2.10 to 192.0.2.40 (31)`, or the one address. */
export function gapText(gap: AddressGap): string {
  return gap.count === 1 ? gap.from : `${gap.from} to ${gap.to} (${gap.count.toLocaleString("en-US")})`;
}

/** What no subnet here can count, and why; "" when nothing is left out. */
export function unplacedText(unplaced: SubnetList["unplaced"] | undefined): string {
  if (!unplaced) return "";
  const { outside, ambiguous } = unplaced;
  const parts = [outside ? `${outside.toLocaleString("en-US")} in no subnet of an interface` : "", ambiguous ? `${ambiguous.toLocaleString("en-US")} in a subnet that more than one VRF has` : ""].filter(Boolean);
  return parts.length ? `Addresses not counted in any subnet: ${parts.join(", and ")}.` : "";
}
