/**
 * The body of a webhook delivery (#42), in the endpoint's format, and its
 * signature. `json` is NerdPoll's own format. `slack` is a Slack incoming
 * webhook message. `teams` is an Adaptive Card message, as a Microsoft Teams
 * workflow ("Post to a channel when a webhook request is received") takes it.
 * The signature is in ../delivery/send.ts, shared with HTTP feeds (#73).
 */
import type { NerdgramLink } from "../consumers/store.js";
import { EVENTS_PER_DELIVERY, NERDGRAM_LINKS_SHOWN, summarizeEvents, type WebhookBatch, type WebhookEvent } from "./events.js";

export type WebhookFormat = "json" | "slack" | "teams";
export const WEBHOOK_FORMATS: readonly WebhookFormat[] = ["json", "slack", "teams"];

/** links: the NerdGram diagrams the delivery links (#138), each once, as its log shows them. */
export type BuiltPayload = { body: string; summary: string; events: string; links: NerdgramLink[] };

/** Each diagram the listed events link, once, in the order first linked (#138). Links without an address are left out. */
export function deliveryLinks(events: WebhookEvent[]): NerdgramLink[] {
  const seen = new Map<string, NerdgramLink>();
  for (const item of events) for (const link of item.nerdgram ?? []) if (link.url && !seen.has(link.url)) seen.set(link.url, link);
  return [...seen.values()];
}

/** How a link reads: the diagram's path, with its connection when the links come from more than one. */
function linkLabel(link: NerdgramLink, links: NerdgramLink[]): string {
  const connections = new Set(links.map((item) => item.connection));
  return connections.size > 1 ? `${link.path} (${link.connection})` : link.path;
}

/** The title line: `NerdPoll1337 · HQ: 2 devices unreachable, 1 link lost`. */
function title(batch: WebhookBatch, summary: string): string {
  return `NerdPoll1337 · ${batch.network ? `${batch.network.name}: ` : ""}${summary}`;
}

/** Slack's mrkdwn treats & < > as markup. */
const slackEscape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function buildPayload(format: WebhookFormat, batch: WebhookBatch, deliveryId: number, createdAt: string): BuiltPayload {
  const listed: WebhookEvent[] = batch.events.slice(0, EVENTS_PER_DELIVERY);
  const more = batch.events.length - listed.length;
  const summary = summarizeEvents(batch.events);
  const events = [...new Set(batch.events.map((item) => item.event))].join(",");
  const lines = [...listed.map((item) => item.text), ...(more > 0 ? [`and ${more} more.`] : [])];
  const links = deliveryLinks(listed);
  const shown = links.slice(0, NERDGRAM_LINKS_SHOWN);
  let body: unknown;
  if (format === "slack") {
    // A Slack link is <address|text>: the address may hold no | or >, and & < > are written as entities.
    const slackLink = (link: NerdgramLink) => `<${slackEscape(link.url!).replace(/\|/g, "%7C")}|${slackEscape(linkLabel(link, links))}>`;
    const open = shown.length > 0 ? [`Open in NerdGram: ${shown.map(slackLink).join(" · ")}${links.length > shown.length ? ` and ${links.length - shown.length} more` : ""}`] : [];
    body = { text: [`*${slackEscape(title(batch, summary))}*`, ...lines.map((line) => `• ${slackEscape(line)}`), ...open].join("\n") };
  } else if (format === "teams") {
    body = {
      type: "message",
      attachments: [
        {
          contentType: "application/vnd.microsoft.card.adaptive",
          content: {
            $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
            type: "AdaptiveCard",
            version: "1.4",
            body: [
              { type: "TextBlock", text: title(batch, summary), weight: "Bolder", wrap: true },
              ...lines.map((line) => ({ type: "TextBlock", text: `- ${line}`, wrap: true, spacing: "None" })),
            ],
            // One button for each diagram the events link (#138).
            ...(shown.length > 0
              ? { actions: shown.map((link) => ({ type: "Action.OpenUrl", title: shown.length === 1 ? "Open in NerdGram" : `Open ${linkLabel(link, links)} in NerdGram`, url: link.url })) }
              : {}),
          },
        },
      ],
    };
  } else {
    body = {
      type: "nerdpoll.events",
      deliveryId,
      createdAt,
      network: batch.network,
      run: batch.run,
      summary,
      events: listed,
      more,
    };
  }
  return { body: JSON.stringify(body), summary, events, links };
}
