import { useState } from "react";
import { Link } from "react-router-dom";
import { errorText, get, put } from "../lib/api";
import type { Settings } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, ConfirmButton, Empty } from "./ui";

/** The tools an assistant gets, as the server's tools/list names them. */
const TOOLS: { name: string; what: string }[] = [
  { name: "list_networks", what: "every network, with its devices and last scan" },
  { name: "search_devices", what: "devices by name, address, serial, vendor, or an endpoint's MAC" },
  { name: "get_device", what: "one device: interfaces, neighbors, VLANs, peers, links, hardware" },
  { name: "find_address", what: "which device, interface, or switch port holds an IP or a MAC" },
  { name: "list_changes", what: "what changed, since a time, by network or device" },
  { name: "get_topology", what: "one network, or several with hybrid links" },
  { name: "crypto_findings", what: "what crypto scans found, and post-quantum readiness" },
  { name: "search_crypto_assets", what: "the CBOM: algorithms, keys, certificates, and protocols in use" },
  { name: "get_crypto_asset", what: "one of them: where it is, and what stops without it" },
  { name: "check_crypto_policy", what: "which endpoints meet NIST, CNSA 2.0, or your own policy" },
  { name: "migration_plan", what: "what each endpoint has to do to become quantum-safe, and by when" },
  { name: "list_scans", what: "scans, newest first" },
  { name: "nerdgram_diagrams", what: "where NerdGram draws each network" },
];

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
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");
  const address = mcpAddress();
  const enabled = data?.settings.mcpEnabled ?? false;

  const turn = async (on: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      await put<{ settings: Settings }>("/settings", { mcpEnabled: on });
      setMessage({ kind: "ok", text: on ? "The MCP server is on." : "The MCP server is off. Open sessions ended." });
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
            key exchange. Every tool reads; none changes anything. A client signs in with an <Link to="/tokens">API token</Link>, and a viewer token is enough.
          </p>
        </div>
        {data ? (
          enabled ? (
            <ConfirmButton
              className="btn"
              label="Turn off"
              question="Turn off the MCP server? Assistants connected now lose their session, and no new one opens until an administrator turns it on again."
              onConfirm={() => turn(false)}
              disabled={busy}
            />
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => void turn(true)} disabled={busy}>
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
          <details className="mcp-tools">
            <summary>The {TOOLS.length} tools</summary>
            <ul>
              {TOOLS.map((item) => (
                <li key={item.name}>
                  <span className="mono">{item.name}</span>: {item.what}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}
