/**
 * The body of a webhook delivery (#42), in the endpoint's format, and its
 * signature. `json` is NerdPoll's own format. `slack` is a Slack incoming
 * webhook message. `teams` is an Adaptive Card message, as a Microsoft Teams
 * workflow ("Post to a channel when a webhook request is received") takes it.
 */
import { createHmac } from "node:crypto";
import { EVENTS_PER_DELIVERY, summarizeEvents, type WebhookBatch, type WebhookEvent } from "./events.js";

export type WebhookFormat = "json" | "slack" | "teams";
export const WEBHOOK_FORMATS: readonly WebhookFormat[] = ["json", "slack", "teams"];

export type BuiltPayload = { body: string; summary: string; events: string };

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
  let body: unknown;
  if (format === "slack") {
    body = { text: [`*${slackEscape(title(batch, summary))}*`, ...lines.map((line) => `• ${slackEscape(line)}`)].join("\n") };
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
  return { body: JSON.stringify(body), summary, events };
}

/**
 * The signature header: `t=<unix seconds>,v1=<hex>`, where hex is the
 * HMAC-SHA256 of `<t>.<body>` with the endpoint's secret. A receiver checks
 * it, and that t is recent, to know the delivery is from NerdPoll and fresh.
 */
export function signature(secret: string, body: string, unixSeconds: number): string {
  const mac = createHmac("sha256", secret).update(`${unixSeconds}.${body}`).digest("hex");
  return `t=${unixSeconds},v1=${mac}`;
}
