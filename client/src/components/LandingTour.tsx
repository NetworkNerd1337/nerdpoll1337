import type { PolicyStatus } from "../lib/types";
import { PolicyStatusPill } from "./CbomBits";

/**
 * What NerdPoll does, on the page of everyone who is not signed in. It is all
 * fixed text: nothing here is read from this server, its version included.
 */

type Item = { title: string; text: string };

const SOURCES: Item[] = [
  { title: "SNMP v2c and v3", text: "Any vendor, with the MIBs you import" },
  { title: "SSH", text: "Each vendor's own commands, where SNMP is off" },
  { title: "gNMI", text: "OpenConfig models, read only" },
  { title: "AWS, Azure, and Google Cloud", text: "Read-only access to their networks" },
  { title: "Agents on your switches", text: "For a site with no server" },
  { title: "TLS, SSH, IKE, and QUIC", text: "Crypto scans, where you allow them" },
];

const OUTPUTS: Item[] = [
  { title: "NerdGram1337", text: "A diagram of each network, updated after every scan" },
  { title: "NetBox", text: "Devices, addresses, VLANs, and cables" },
  { title: "Prometheus and Ansible", text: "What to monitor, and what to automate" },
  { title: "Slack, Teams, and your own apps", text: "What changed, over signed webhooks and feeds" },
  { title: "AI assistants and scripts", text: "An MCP server and a full HTTP API" },
  { title: "CycloneDX CBOM", text: "Your cryptography, for auditors and pipelines" },
];

/** One curve from the middle of each row to the hub. The rows share the height, so the curves stretch with it. */
function Wires({ count, side }: { count: number; side: "in" | "out" }) {
  return (
    <svg className="flow-wires" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => {
        const y = ((i + 0.5) / count) * 100;
        const d = side === "in" ? `M0 ${y} C60 ${y} 40 50 100 50` : `M0 50 C60 50 40 ${y} 100 ${y}`;
        return <path key={i} d={d} vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
  );
}

function FlowList({ title, items }: { title: string; items: Item[] }) {
  return (
    <div className="flow-side">
      <h3>{title}</h3>
      <ul>
        {items.map((item) => (
          <li key={item.title}>
            <strong>{item.title}</strong>
            <span>{item.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** NIST's dates as the CBOM page applies them (server/src/crypto/policies.ts). */
const NIST: { name: string; more?: string; use: string; days: [PolicyStatus, PolicyStatus, PolicyStatus] }[] = [
  { name: "3DES", use: "Encryption", days: ["disallowed", "disallowed", "disallowed"] },
  { name: "HMAC-SHA-1", use: "Integrity", days: ["acceptable", "disallowed", "disallowed"] },
  { name: "RSA-2048", use: "Certificates", days: ["acceptable", "deprecated", "disallowed"] },
  { name: "ECDSA P-256", use: "Certificates", days: ["acceptable", "deprecated", "disallowed"] },
  { name: "X25519", more: "MLKEM768", use: "Key exchange", days: ["acceptable", "acceptable", "acceptable"] },
];

function NistTable() {
  return (
    <div className="tour-nist">
      <table>
        <caption>NIST&apos;s transition, as the CBOM page checks it</caption>
        <thead>
          <tr>
            <th scope="col">Algorithm</th>
            <th scope="col">Today</th>
            <th scope="col">2031</th>
            <th scope="col">2036</th>
          </tr>
        </thead>
        <tbody>
          {NIST.map((row) => (
            <tr key={row.name}>
              <th scope="row">
                <code>
                  {row.name}
                  {row.more ? (
                    <>
                      <wbr />
                      {row.more}
                    </>
                  ) : null}
                </code>
                <span>{row.use}</span>
              </th>
              {row.days.map((status, i) => (
                <td key={i}>
                  <PolicyStatusPill status={status} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A switch with the agent's container inside it, the devices it reads, and the one connection it makes. */
function SwitchDrawing() {
  const ports = Array.from({ length: 12 }, (_, i) => i);
  const near = [70, 160, 250];
  return (
    <svg
      className="tour-switch"
      viewBox="0 0 480 300"
      role="img"
      aria-label="A polling agent in a container on a switch. It reads three devices near it and connects to NerdPoll at another site."
    >
      <path className="wire" d="M160 132 V92 M160 92 H70 V64 M160 92 V64 M160 92 H250 V64" />
      <path className="wire live" d="M345 200 V252" />
      {near.map((x) => (
        <g key={x}>
          <rect className="box" x={x - 34} y={24} width={68} height={40} rx={9} />
          <path className="mark" d={`M${x - 18} 39 h36 M${x - 18} 49 h22`} />
        </g>
      ))}
      <rect className="chassis" x={20} y={132} width={440} height={68} rx={12} />
      {ports.map((i) => (
        <rect key={i} className={i === 5 ? "port lit" : "port"} x={38 + (i % 6) * 32} y={i < 6 ? 146 : 170} width={22} height={16} rx={3} />
      ))}
      <rect className="agent" x={250} y={144} width={190} height={44} rx={9} />
      <text className="agent-text" x={345} y={171} textAnchor="middle">
        Polling agent
      </text>
      <rect className="box" x={265} y={252} width={160} height={40} rx={20} />
      <text className="label" x={345} y={277} textAnchor="middle">
        Your NerdPoll
      </text>
      <text className="note" x={330} y={231} textAnchor="end">
        Mutual TLS, outbound only
      </text>
    </svg>
  );
}

const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: "Discover",
    items: [
      { title: "On a schedule or on demand", text: "Scan CIDR blocks, ranges, or names, and follow CDP and LLDP neighbors to new devices." },
      { title: "Down to the details", text: "Port-channels, VLANs, VRFs, routing peers, redundant gateways, firewall and MLAG pairs, spanning tree, access points, and virtual machines." },
      { title: "Cloud to ground", text: "VPN tunnels and BGP sessions in the cloud, joined to the routers at their other end." },
      { title: "Unknown hosts", text: "An AI model, on your own computer or in the cloud, suggests what they are. Off until you turn it on." },
    ],
  },
  {
    title: "See",
    items: [
      { title: "Inventory", text: "Search, filter, and export every device, part, interface, and address." },
      { title: "Map", text: "One network or all of them, drawn from the links NerdPoll found." },
      { title: "Changes", text: "What each scan found new, changed, or gone." },
      { title: "Configuration backups", text: "Compare any two, with the secrets masked." },
    ],
  },
  {
    title: "Run it safely",
    items: [
      { title: "Locked down", text: "Encrypted credentials, two-factor sign-in, single sign-on, and an audit log." },
      { title: "HTTPS", text: "Generate a certificate with one button, or bring your own." },
      { title: "More than one site", text: "NerdPolls at other sites share the scans, and a second master can take over." },
      { title: "Backups and metrics", text: "Check a backup before you need it, and watch NerdPoll with Prometheus." },
    ],
  },
];

export function LandingTour() {
  return (
    <div className="tour">
      <section className="tour-flow" aria-labelledby="tour-flow-title">
        <h2 id="tour-flow-title">One inventory between your network and your tools</h2>
        <div className="flow">
          <FlowList title="It reads" items={SOURCES} />
          <Wires count={SOURCES.length} side="in" />
          <div className="flow-hub">
            <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
              <circle cx="32" cy="32" r="29" />
              <circle cx="32" cy="32" r="20" />
              <circle className="hot" cx="32" cy="32" r="11" />
            </svg>
            <strong>NerdPoll1337</strong>
            <span>Devices, links, changes, and cryptography</span>
          </div>
          <Wires count={OUTPUTS.length} side="out" />
          <FlowList title="It feeds" items={OUTPUTS} />
        </div>
      </section>

      <section className="tour-spot" aria-labelledby="tour-crypto-title">
        <div className="tour-words">
          <h2 id="tour-crypto-title">Every algorithm your network uses, and when it has to go</h2>
          <p>
            Crypto scans record the protocols, certificates, and keys each address really offers. The CBOM, a bill of materials for
            cryptography, turns them into a plan.
          </p>
          <ul>
            <li>See what is broken now and what a quantum computer will break.</li>
            <li>Check it against NIST&apos;s transition, CNSA 2.0, and your own rules.</li>
            <li>Find out what stops working before you turn an algorithm off.</li>
            <li>Get the steps to post-quantum cryptography, the most urgent first.</li>
          </ul>
        </div>
        <NistTable />
      </section>

      <section className="tour-spot flip" aria-labelledby="tour-agent-title">
        <div className="tour-words">
          <h2 id="tour-agent-title">No server at the branch? Poll from the switch</h2>
          <p>
            A small polling agent runs in a container on a Cisco Catalyst 9000 that can host applications. It reads the devices near it and
            answers to your NerdPoll.
          </p>
          <ul>
            <li>NerdPoll checks the switch and shows you every command before it installs anything.</li>
            <li>It installs, updates, and removes the agent over SSH, each time with your two-factor code.</li>
            <li>The agent opens no port and keeps no device credential on the switch&apos;s disk.</li>
          </ul>
        </div>
        <SwitchDrawing />
      </section>

      <section className="tour-more" aria-label="More of what NerdPoll does">
        {GROUPS.map((group) => (
          <div key={group.title}>
            <h2>{group.title}</h2>
            <dl>
              {group.items.map((item) => (
                <div key={item.title}>
                  <dt>{item.title}</dt>
                  <dd>{item.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </section>
    </div>
  );
}
