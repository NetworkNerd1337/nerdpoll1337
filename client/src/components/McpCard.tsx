import { useState } from "react";
import { Link } from "react-router-dom";
import { errorText, get, put } from "../lib/api";
import type { McpTool, Settings } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, ConfirmButton, Empty } from "./ui";

const GROUPS: { id: McpTool["group"]; label: string }[] = [
  { id: "inventory", label: "Inventory" },
  { id: "scans", label: "Scans" },
  { id: "crypto", label: "Cryptography" },
  { id: "outputs", label: "Outputs" },
  { id: "configuration", label: "Configuration" },
];

/** The API token a tool needs, in words. */
const NEEDS: Record<McpTool["who"], string> = { user: "viewer token", scan: "scan token", admin: "admin token" };

/** The address clients connect to: this NerdPoll, as the browser reaches it. */
export function mcpAddress(origin = window.location.origin): string {
  return `${origin}/api/mcp`;
}

/** Ready-made client configurations. The token stays in an environment variable, never in the file or a command line. */
export function mcpConfigs(address: string): { id: string; label: string; hint: string; text: string }[] {
  const json = { mcpServers: { nerdpoll: { type: "http", url: address, headers: { Authorization: "Bearer ${NERDPOLL_TOKEN}" } } } };
  return [
    {
      id: "claude-code",
      label: "Claude Code",
      hint: "Run in your project. It writes .mcp.json, which reads the token from NERDPOLL_TOKEN when Claude Code starts.",
      text: `claude mcp add --transport http --scope project nerdpoll ${address} --header 'Authorization: Bearer \${NERDPOLL_TOKEN}'`,
    },
    {
      id: "json",
      label: ".mcp.json and other clients",
      hint: "For a client that takes a server's URL and headers. Some name the top key servers instead of mcpServers.",
      text: `${JSON.stringify(json, null, 2)}\n`,
    },
  ];
}

/** The MCP server (#139): on or off, the address, and configurations to copy. */
export function McpCard() {
  const { data, error, reload } = useLoad(() => get<{ settings: Settings }>("/settings"), []);
  const tools = useLoad(() => get<{ items: McpTool[] }>("/mcp/tools"), []);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");
  const address = mcpAddress();
  const enabled = data?.settings.mcpEnabled ?? false;
  const changes = data?.settings.mcpChanges ?? false;

  const save = async (patch: Partial<Settings>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await put<{ settings: Settings }>("/settings", patch);
      setMessage({ kind: "ok", text: done });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    } finally {
      setBusy(false);
    }
  };

  const copy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
    } catch {
      setMessage({ kind: "error", text: "Copy did not work here. Select the text and copy it by hand." });
    }
  };

  return (
    <section className="card mcp-card" aria-labelledby="mcp-server">
      <div className="card-head">
        <div>
          <h2 id="mcp-server">MCP server</h2>
          <p className="muted small">
            Lets an assistant such as Claude answer questions from the inventory: which port a host is on, what changed this week, which VPN gateways lack post-quantum
            key exchange. A client signs in with an <Link to="/tokens">API token</Link>, whose role decides its tools. A viewer token is enough to read.
          </p>
        </div>
        {data ? (
          enabled ? (
            <ConfirmButton
              className="btn"
              label="Turn off"
              question="Turn off the MCP server? Assistants connected now lose their session, and no new one opens until an administrator turns it on again."
              onConfirm={() => save({ mcpEnabled: false }, "The MCP server is off. Open sessions ended.")}
              disabled={busy}
            />
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => void save({ mcpEnabled: true }, "The MCP server is on.")} disabled={busy}>
              Turn on
            </button>
          )
        ) : null}
      </div>
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!data ? (
        error ? null : <Empty>Loading…</Empty>
      ) : (
        <>
          <dl className="mcp-facts">
            <div>
              <dt>State</dt>
              <dd>
                <span className={`pill ${enabled ? "pill-ok" : ""}`}>
                  <span className="dot" aria-hidden="true" />
                  {enabled ? "On" : "Off"}
                </span>
              </dd>
            </div>
            <div>
              <dt>Changes</dt>
              <dd className="mcp-changes">
                <span className={`pill ${changes ? "pill-warn" : ""}`}>
                  <span className="dot" aria-hidden="true" />
                  {changes ? "Allowed" : "Not allowed"}
                </span>
                {changes ? (
                  <button type="button" className="btn btn-small" onClick={() => void save({ mcpChanges: false }, "An assistant can now only read.")} disabled={busy}>
                    Stop changes
                  </button>
                ) : (
                  <ConfirmButton
                    className="btn btn-small"
                    label="Allow changes"
                    question="Let assistants change things? One with a scan token can start and cancel scans. One with an admin token can also change and delete networks, devices, and settings, and write to NerdGram and NetBox. A viewer token still only reads. Every change is in the audit log under the token's name."
                    onConfirm={() => save({ mcpChanges: true }, "An assistant with a scan or admin token can now change things.")}
                    disabled={busy}
                  />
                )}
                <span className="small muted">{changes ? "A client sees the added tools once it connects again." : "Every tool only reads, whatever the token's role."}</span>
              </dd>
            </div>
            <div>
              <dt>Address</dt>
              <dd className="mcp-address">
                <code aria-label="MCP server address">{address}</code>
                <button type="button" className="btn btn-small" onClick={() => void copy("address", address)}>
                  {copied === "address" ? "Copied" : "Copy"}
                </button>
              </dd>
            </div>
            <div>
              <dt>Transport</dt>
              <dd className="small">Streamable HTTP, JSON answers, MCP 2025-11-25 (also 2025-06-18 and 2025-03-26)</dd>
            </div>
          </dl>
          {!enabled ? <p className="small muted">Turn the server on first: until then it refuses every client.</p> : null}
          <div className="mcp-configs">
            {mcpConfigs(address).map((config) => (
              <div key={config.id} className="mcp-config">
                <div className="mcp-config-head">
                  <h3 id={`mcp-${config.id}`}>{config.label}</h3>
                  <button type="button" className="btn btn-small" onClick={() => void copy(config.id, config.text)} aria-label={`Copy the ${config.label} configuration`}>
                    {copied === config.id ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre aria-labelledby={`mcp-${config.id}`}>{config.text}</pre>
                <p className="small muted">{config.hint}</p>
              </div>
            ))}
          </div>
          <p className="small muted">
            Set <span className="mono">NERDPOLL_TOKEN</span> to the token in the shell that starts the client. NerdPoll records each session in the audit log under the
            token's name.
          </p>
          <Banner>{tools.error}</Banner>
          {tools.data ? <Tools items={tools.data.items} changes={changes} /> : null}
        </>
      )}
    </section>
  );
}

/** Every tool by group, with the token it needs. One that changes something is marked, and says so while changes are not allowed. */
function Tools({ items, changes }: { items: McpTool[]; changes: boolean }) {
  return (
    <div className="mcp-tools">
      <h3>The {items.length} tools</h3>
      {GROUPS.map((group) => {
        const mine = items.filter((item) => item.group === group.id);
        const writes = mine.filter((item) => item.changes).length;
        return (
          <details key={group.id}>
            <summary>
              {group.label}{" "}
              <span className="small muted">
                {mine.length - writes} read{writes > 0 ? `, ${writes} change something` : ""}
              </span>
            </summary>
            <ul>
              {mine.map((item) => (
                <li key={item.name}>
                  <div className="mcp-tool-head">
                    <span className="mono">{item.name}</span>
                    <span className="pill">{NEEDS[item.who]}</span>
                    {item.changes ? <span className={`pill ${changes ? "pill-warn" : ""}`}>{changes ? "changes" : "changes, not allowed"}</span> : null}
                  </div>
                  <p className="small muted">{item.description}</p>
                </li>
              ))}
            </ul>
          </details>
        );
      })}
    </div>
  );
}
