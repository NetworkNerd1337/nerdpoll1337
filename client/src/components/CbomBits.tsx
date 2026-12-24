import { useState } from "react";
import type { AssetKind, PolicyStatus, QuantumStatus } from "../lib/types";

/** Shared pieces of the CBOM page (#185 to #187). */

/** Worst first, the order of every bar, legend, and filter. */
export const QUANTUM: { id: QuantumStatus; label: string; detail: string }[] = [
  { id: "weak", label: "Broken now", detail: "Broken or too weak already, without a quantum computer" },
  { id: "vulnerable", label: "Quantum-vulnerable", detail: "A large quantum computer breaks it: RSA, elliptic curves, Diffie-Hellman" },
  { id: "partly", label: "Key exchange safe", detail: "A protocol whose key exchange is post-quantum and whose signatures are not yet" },
  { id: "safe", label: "Quantum-safe", detail: "No known quantum attack breaks it: ML-KEM, ML-DSA, AES, SHA-2" },
  { id: "unknown", label: "Not known", detail: "NerdPoll does not know this algorithm" },
];

export function QuantumPill({ status }: { status: QuantumStatus }) {
  const known = QUANTUM.find((item) => item.id === status)!;
  return (
    <span className={`pill quantum quantum-${status}`} title={known.detail}>
      {known.label}
    </span>
  );
}

export const KINDS: { id: AssetKind; label: string; one: string }[] = [
  { id: "protocol", label: "Protocols", one: "Protocol" },
  { id: "certificate", label: "Certificates", one: "Certificate" },
  { id: "key", label: "Keys", one: "Key" },
  { id: "algorithm", label: "Algorithms", one: "Algorithm" },
];

const STATUS: Record<PolicyStatus, { label: string; tone: string }> = {
  acceptable: { label: "Allowed", tone: "pill-ok" },
  deprecated: { label: "Deprecated", tone: "pill-warn" },
  unapproved: { label: "Not approved", tone: "pill-warn" },
  disallowed: { label: "Not allowed", tone: "pill-bad" },
};

export function PolicyStatusPill({ status }: { status: PolicyStatus }) {
  return <span className={`pill ${STATUS[status].tone}`}>{STATUS[status].label}</span>;
}

/** `2031-01-01` as "January 1, 2031": a calendar day, so never moved by the reader's time zone. */
export function dayText(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" });
}

export type BarPart = { id: string; label: string; value: number; className: string };

/** A share of a whole as one bar: its parts in order, a gap between them, and each part's count on hover. The legend is beside it, never here. */
export function ShareBar({ parts, label, tall }: { parts: BarPart[]; label: string; tall?: boolean }) {
  const shown = parts.filter((part) => part.value > 0);
  const total = shown.reduce((sum, part) => sum + part.value, 0);
  return (
    <div className={`share-bar${tall ? " tall" : ""}`} role="img" aria-label={`${label}: ${parts.map((part) => `${part.value} ${part.label}`).join(", ")}`}>
      {shown.map((part) => (
        <span key={part.id} className={`share-part ${part.className}`} style={{ flexGrow: part.value }} title={`${part.label}: ${part.value} of ${total} (${Math.round((part.value / total) * 100)}%)`} />
      ))}
    </div>
  );
}

const FEW = 6;

/** A few words in bold and the names they are about, the first few until asked for all; nothing where there is none. */
export function ChipRow({ label, names }: { label: string; names: string[] }) {
  const [all, setAll] = useState(false);
  if (names.length === 0) return null;
  return (
    <div className="cbom-chips">
      <strong>{label}</strong>
      {(all ? names : names.slice(0, FEW)).map((name) => (
        <span key={name} className="cbom-chip plain">
          {name}
        </span>
      ))}
      {names.length > FEW ? (
        <button type="button" className="btn btn-small btn-ghost" onClick={() => setAll(!all)}>
          {all ? "Fewer" : `${names.length - FEW} more`}
        </button>
      ) : null}
    </div>
  );
}
