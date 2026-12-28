import { Link } from "react-router-dom";
import { HOST_STATUS, HOST_TYPE_LABEL } from "../lib/ai";
import type { AiHostStatus, AiIdentity, AiVerdict, Identified } from "../lib/types";

/** Shared pieces of AI identification (#199). */

export function HostStatusPill({ status }: { status: AiHostStatus }) {
  return <span className={`pill ${HOST_STATUS[status].tone}`}>{HOST_STATUS[status].label}</span>;
}

/** What a person accepted a host as (#238), beside what NerdPoll read. It opens the host, where the decision can be changed. */
export function IdentifiedAs({ identified, address }: { identified: Identified; address: string }) {
  return (
    <span className="ai-as">
      <Link to={`/devices?tab=hosts&q=${encodeURIComponent(address)}`} title={`${HOST_TYPE_LABEL[identified.type]}. NerdPoll does not poll ${address}: AI identification suggested this, and a person accepted it`}>
        {identified.name}
      </Link>
      <span className="pill">Identified by AI</span>
    </span>
  );
}

/** Whether the clues themselves name it. A model's own guess must not look the same. */
export function BasisPill({ named }: { named: boolean }) {
  return named ? (
    <span className="pill pill-ok" title="The maker or the product stands in the clues this answer goes by">
      Named in the clues
    </span>
  ) : (
    <span className="pill pill-warn" title="No clue names the maker or the product. The model worked it out, so check it">
      Model&apos;s guess
    </span>
  );
}

const CONFIDENCE = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };

export function ConfidencePill({ confidence }: { confidence: AiIdentity["confidence"] }) {
  return (
    <span className="pill" title="How sure the model says it is. Models are often too sure">
      {CONFIDENCE[confidence]}
    </span>
  );
}

/** What the model made of the sample host, under the test's result. */
export function VerdictLine({ verdict }: { verdict: AiVerdict }) {
  return (
    <span className="ai-verdict small">
      {verdict.known ? `${[verdict.vendor, verdict.product].filter(Boolean).join(" ") || HOST_TYPE_LABEL[verdict.type]} (${HOST_TYPE_LABEL[verdict.type].toLowerCase()}). ` : "It could not tell. "}
      {verdict.reason}
    </span>
  );
}
