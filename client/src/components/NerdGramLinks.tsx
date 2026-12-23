import type { ReactNode } from "react";
import { When } from "./ui";
import type { Consumer, NerdGramDiagram } from "../lib/types";

/** A link that opens a diagram in NerdGram, in a new tab (#118). */
export function OpenInNerdGram({ url, name, children }: { url: string; name: string; children?: ReactNode }) {
  return (
    <a
      className="open-nerdgram"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open ${name} in NerdGram`}
      aria-label={children ? undefined : `Open ${name} in NerdGram`}
    >
      {children ?? "Open in NerdGram"} <span aria-hidden="true">↗</span>
    </a>
  );
}

/**
 * Where a network stands in NerdGram (#118): for each connection that sends it,
 * when its diagram was last sent, with a link to it, or why it was not.
 */
export function NerdGramCell({ networkId, networkName, consumers, diagrams }: { networkId: number; networkName: string; consumers: Consumer[]; diagrams: NerdGramDiagram[] }) {
  const sending = consumers.filter((consumer) => consumer.allNetworks || consumer.networkIds.includes(networkId));
  if (sending.length === 0) return <span className="muted small">Not sent</span>;
  return (
    <div className="nerdgram-cell small">
      {sending.map((consumer) => {
        const record = diagrams.find((item) => item.consumerId === consumer.id && item.networkId === networkId);
        const who = consumers.length > 1 ? <span className="nerdgram-who">{consumer.name}</span> : null;
        return (
          <div className="nerdgram-line" key={consumer.id} data-connection={consumer.name}>
            {who}
            {!record ? (
              <span className="muted">Not sent yet</span>
            ) : record.status === "failed" ? (
              <>
                <span className="pill pill-bad" title={record.message}>
                  <span className="dot" aria-hidden="true" />
                  Failed
                </span>
                {record.url ? <OpenInNerdGram url={record.url} name={networkName}>Open</OpenInNerdGram> : null}
              </>
            ) : record.url && record.sentAt ? (
              <OpenInNerdGram url={record.url} name={networkName}>
                Sent <When at={record.sentAt} />
              </OpenInNerdGram>
            ) : (
              <span className="muted" title={record.message}>
                {record.status === "skipped" ? "Nothing to send yet" : "Not sent yet"}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
