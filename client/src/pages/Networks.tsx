import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CredentialPicker } from "../components/CredentialPicker";
import { NetworkImport } from "../components/NetworkImport";
import { NerdGramCell } from "../components/NerdGramLinks";
import { Banner, ExportLink, ConfirmButton, ConfirmDialog, Empty, Field, Modal, PageHead, Pager, StatusPill, When, useBusy } from "../components/ui";
import { del, errorText, get, post, put, query } from "../lib/api";
import { NODE_STATE, cryptoFrom, pollersText, polls } from "../lib/cluster";
import { scanEstimate, tierTitle } from "../lib/crypto";
import { CONTROLLER_KINDS, CONTROLLERS, isController } from "../lib/controllers";
import { every, KIND_LABEL } from "../lib/format";
import { useSession } from "../lib/session";
import { usePaged } from "../lib/paging";
import type { ClusterNode, ClusterStatus, Consumer, Credential, CryptoEstimate, CryptoPlan, CryptoPortTier, CryptoScan, CryptoScope, NerdGramDiagram, Network, NetworkInput, ScanRun, Settings } from "../lib/types";
import { useLoad } from "../lib/useLoad";

const BLANK: NetworkInput = {
  name: "",
  kind: "devices",
  cloudCredentialId: null,
  cloudScope: "",
  includeInstances: false,
  description: "",
  site: "",
  targets: "",
  exclusions: "",
  snmpCredentialIds: [],
  sshCredentialIds: [],
  sshMode: "off",
  sshDiscovery: false,
  collectEndpoints: false,
  configBackups: false,
  rescanOnMessages: false,
  staleAfterDays: 0,
  removeAfterDays: 0,
  omitStale: false,
  snmpPort: 161,
  snmpTimeoutMs: 2000,
  snmpRetries: 1,
  concurrency: 32,
  crawlNeighbors: false,
  crawlScope: "",
  crawlDepth: 2,
  scheduleEnabled: false,
  scheduleMinutes: 1440,
  cryptoPortTier: "default",
  cryptoCustomPorts: "",
  cryptoScheduleEnabled: false,
  cryptoScheduleMinutes: 10080,
  cryptoScheduleScope: "devices",
  cryptoUdp: false,
  gnmiMode: "off",
  gnmiPort: 9339,
  gnmiCredentialIds: [],
  pollNodes: ["master"],
};

const SCHEDULES = [
  { value: 15, label: "Every 15 minutes" },
  { value: 30, label: "Every 30 minutes" },
  { value: 60, label: "Every hour" },
  { value: 240, label: "Every 4 hours" },
  { value: 720, label: "Every 12 hours" },
  { value: 1440, label: "Every day" },
  { value: 10080, label: "Every week" },
];

/** How often a crypto scan may run on its own schedule: at least hourly (#92). */
const CRYPTO_SCHEDULES = [
  { value: 360, label: "Every 6 hours" },
  { value: 720, label: "Every 12 hours" },
  { value: 1440, label: "Every day" },
  { value: 10080, label: "Every week" },
  { value: 43200, label: "Every 30 days" },
];

const PORT_TIERS: { value: CryptoPortTier; title: string; detail: string }[] = [
  { value: "default", title: "Default", detail: "Where TLS and SSH usually listen: web, mail, directory, remote access, and management ports." },
  { value: "extended", title: "Extended", detail: "The default ports, and less common ones where TLS is often found: alternate HTTPS, consoles, message queues, databases, and cluster APIs." },
  { value: "custom", title: "Custom", detail: "The default ports, and the ports and ranges you list." },
  { value: "all", title: "All ports", detail: "Every TCP port, 1 to 65,535. Slow, and your security tools will see a port scan." },
];

/** A custom range this wide or wider is warned about, as All ports is. */
const WIDE_PORTS = 1000;

export function NetworksPage() {
  const { isAdmin, nodeRole } = useSession();
  const navigate = useNavigate();
  const { data, error, reload } = useLoad(() => get<{ items: Network[] }>("/networks"), [], 10000);
  const settings = useLoad(() => get<{ settings: Settings }>("/settings"), []);
  // Where each network stands in NerdGram (#118): administrators only, as the diagrams' links hold NerdGram's address.
  const nerdgram = useLoad(
    () =>
      isAdmin
        ? Promise.all([get<{ items: Consumer[] }>("/nerdgram"), get<{ items: NerdGramDiagram[] }>("/nerdgram/diagrams")]).then(([consumers, diagrams]) => ({ consumers: consumers.items, diagrams: diagrams.items }))
        : Promise.resolve(null),
    [isAdmin],
    30000,
  );
  const consumers = nerdgram.data?.consumers ?? [];
  // Which nodes poll each network (#163), on the master of a cluster.
  const cluster = useLoad(() => get<ClusterStatus>("/cluster"), [], 30000);
  const clusterNodes = cluster.data?.role === "master" ? cluster.data.nodes : null;
  const paged = usePaged(data?.items, "");
  const [editing, setEditing] = useState<Network | "new" | null>(null);
  const [importing, setImporting] = useState(false);
  const [cryptoFor, setCryptoFor] = useState<Network | null>(null);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const canScan = isAdmin || (nodeRole !== "standby" && settings.data?.settings.allowUserScans === true);
  const scanning = useBusy();

  const scan = async (network: Network) => {
    setActionError("");
    setMessage("");
    try {
      const res = await post<{ run: ScanRun; alreadyRunning: boolean }>(`/networks/${network.id}/scan`);
      navigate(`/scans/${res.run.id}`);
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };

  const remove = async (network: Network) => {
    setActionError("");
    setMessage("");
    try {
      await del(`/networks/${network.id}`);
      setMessage(`Deleted ${network.name}. Its devices stay in the inventory.`);
      await reload();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };

  return (
    <>
      <PageHead title="Networks" docs="networks" lead="Address ranges, controllers, and cloud accounts NerdPoll scans, with the credentials and schedule for each.">
        <ExportLink href="/api/networks/export.csv" title="Every network's targets, credentials by name, schedule, and last scan" />
        {isAdmin ? (
          <button type="button" className="btn" onClick={() => setImporting(true)} title="Networks from a CSV file, or from NetBox's sites and prefixes">
            Import
          </button>
        ) : null}
        {isAdmin ? (
          <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
            Add network
          </button>
        ) : null}
      </PageHead>
      <Banner>{error || actionError}</Banner>
      <Banner kind="ok">{message}</Banner>
      <section className="card">
        {!data ? (
          error ? null : (
            <Empty>Loading networks…</Empty>
          )
        ) : data.items.length === 0 ? (
          <Empty>{isAdmin ? "No networks yet. Add one to start discovering devices." : "No networks are defined yet."}</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Network</th>
                  <th>Targets</th>
                  <th>Schedule</th>
                  <th>Devices</th>
                  <th>Last scan</th>
                  {consumers.length > 0 ? <th>NerdGram</th> : null}
                  <th />
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((network) => (
                  <tr key={network.id}>
                    <td>
                      <strong>{network.name}</strong>
                      {network.cryptoAllowed ? (
                        <div>
                          <span className="pill pill-accent crypto-allowed-pill" title={`Crypto scans allowed by ${network.cryptoAuthorizedBy}`}>
                            Crypto scans allowed
                          </span>
                          {network.cryptoUdp ? (
                            <span className="pill crypto-udp-pill" title="Crypto scans also try IKE on UDP 500 and 4500, DTLS on 4433, 3391, and 5684, and QUIC on 443 and 853">
                              + UDP: IKE, DTLS, QUIC
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                      {clusterNodes && network.kind === "devices" ? (
                        network.pollNodes.length > 0 ? (
                          <div className="muted small">Polled by {pollersText(network.pollNodes, clusterNodes)}</div>
                        ) : (
                          <div>
                            <span className="pill pill-bad" title="The only node that polled it was removed. Choose another under Edit.">
                              No node polls it
                            </span>
                          </div>
                        )
                      ) : null}
                      {network.site ? (
                        <div className="muted small">
                          Site: {network.site}
                          {network.netboxSite ? (
                            <span className="pill netbox-site-pill" title="Imported from a NetBox site: an import from NetBox updates its targets from the site's prefixes">
                              NetBox
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                      {network.description ? <div className="muted small">{network.description}</div> : null}
                    </td>
                    <td className="mono small">
                      {network.kind !== "devices" ? <span className="pill">{KIND_LABEL[network.kind]}</span> : null}{" "}
                      {(network.kind === "azure" || isController(network.kind)) && scopeOf(network).length === 0 ? <span className="muted">Every {isController(network.kind) ? CONTROLLERS[network.kind].scope : "subscription"}</span> : scopeOf(network).slice(0, 3).join(", ")}
                      {scopeOf(network).length > 3 ? " …" : ""}
                    </td>
                    <td className="small">
                      {network.scheduleEnabled ? (
                        <>
                          {every(network.scheduleMinutes)}
                          <div className="muted">
                            <When at={network.nextRunAt} prefix="next" />
                          </div>
                        </>
                      ) : (
                        <span className="muted">On demand</span>
                      )}
                      {network.cryptoAllowed && network.cryptoScheduleEnabled ? (
                        <div className="crypto-schedule">
                          <span className="pill pill-accent">Crypto</span>
                          <div>{every(network.cryptoScheduleMinutes)}</div>
                          <div className="muted">
                            <When at={network.cryptoNextRunAt} prefix="next" />
                          </div>
                        </div>
                      ) : null}
                    </td>
                    <td>
                      {network.deviceCount > 0 ? (
                        <Link to={`/devices?networkId=${network.id}`} aria-label={`Show the ${network.deviceCount} ${network.deviceCount === 1 ? "device" : "devices"} of ${network.name}`}>
                          {network.deviceCount}
                        </Link>
                      ) : (
                        0
                      )}
                    </td>
                    <td>
                      {network.lastRun ? (
                        <Link to={`/scans/${network.lastRun.id}`}>
                          <StatusPill status={network.lastRun.status} />
                        </Link>
                      ) : (
                        <span className="muted">Never</span>
                      )}
                      {network.lastRun?.finishedAt ? <div className="muted small">
                          <When at={network.lastRun.finishedAt} />
                        </div> : null}
                    </td>
                    {consumers.length > 0 ? (
                      <td>
                        <NerdGramCell networkId={network.id} networkName={network.name} consumers={consumers} diagrams={nerdgram.data?.diagrams ?? []} />
                      </td>
                    ) : null}
                    <td className="actions wrap pairs">
                      {canScan ? (
                        <button
                          type="button"
                          className="btn btn-small btn-primary"
                          disabled={scanning.busy}
                          onClick={() => void scanning.run(() => scan(network))}
                        >
                          Scan now
                        </button>
                      ) : null}
                      {isAdmin && network.kind === "devices" && network.cryptoAllowed ? (
                        <button type="button" className="btn btn-small btn-crypto" onClick={() => setCryptoFor(network)}>
                          Crypto scan
                        </button>
                      ) : null}
                      {isAdmin ? (
                        <>
                          <button type="button" className="btn btn-small" onClick={() => setEditing(network)}>
                            Edit
                          </button>
                          <ConfirmButton
                            label="Delete"
                            question={`Delete the network ${network.name}? Discovered devices stay in the inventory.`}
                            onConfirm={() => remove(network)}
                          />
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager state={paged.state} total={paged.total} label="Network pages" />
      </section>
      {cryptoFor ? <CryptoScanDialog network={cryptoFor} perSecond={settings.data?.settings.cryptoConnectionsPerSecond ?? 20} onClose={() => setCryptoFor(null)} /> : null}
      {editing ? (
        <NetworkForm
          network={editing === "new" ? null : editing}
          nodes={clusterNodes}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setMessage(`Saved ${name}.`);
            void reload();
          }}
        />
      ) : null}
      {importing ? (
        <NetworkImport
          onClose={() => setImporting(false)}
          onDone={(text) => {
            setImporting(false);
            setActionError("");
            setMessage(text);
            void reload();
          }}
        />
      ) : null}
    </>
  );
}

/** Which nodes of the cluster poll a network (#163). */
function NodePicker({ nodes, selected, onChange }: { nodes: ClusterNode[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const every = selected.includes("all");
  const master = nodes.find((node) => node.active);
  // The master by its own ID reads the same as "master".
  const isOn = (node: ClusterNode) => every || selected.includes(node.id) || (node === master && selected.includes("master"));
  const toggle = (node: ClusterNode, on: boolean) => {
    const own = node === master ? ["master", node.id] : [node.id];
    const rest = selected.filter((id) => !own.includes(id));
    onChange(on ? [...rest, own[0]!] : rest);
  };
  return (
    <fieldset>
      <legend>Polled by</legend>
      <p className="muted small">
        The nodes that read this network&apos;s devices, and run its crypto scans. Several share the addresses, so choose only nodes that can reach all of them; give a
        site that only one node reaches a network of its own.
      </p>
      <div className="node-picker">
        <label className="check">
          <input type="checkbox" checked={every} onChange={(event) => onChange(event.target.checked ? ["all"] : ["master"])} />
          <span>Every node, and each one that joins later</span>
        </label>
        {nodes.filter(polls).map((node) => (
          <label key={node.id} className="check">
            <input type="checkbox" checked={isOn(node)} disabled={every} onChange={(event) => toggle(node, event.target.checked)} />
            <span>
              {node.name} <span className="muted small">{node === master ? "the master" : "slave"}</span>
              {node.state === "online" ? null : <span className={`pill ${NODE_STATE[node.state].pill}`}>{NODE_STATE[node.state].label}</span>}
            </span>
          </label>
        ))}
      </div>
      {selected.length === 0 ? <Banner>Choose at least one node. No scan of this network runs without one.</Banner> : null}
    </fieldset>
  );
}

/** What a network scans: its targets, or a cloud network's regions or subscriptions. */
function scopeOf(network: Network): string[] {
  // Targets take commas too; a controller's or a cloud's names can have one in them.
  return (network.kind === "devices" ? network.targets.split(/[\n,]/) : network.cloudScope.split("\n")).map((part) => part.trim()).filter(Boolean);
}

function NetworkForm({ network, nodes, onClose, onSaved }: { network: Network | null; nodes: ClusterNode[] | null; onClose: () => void; onSaved: (name: string) => void }) {
  const [form, setForm] = useState<NetworkInput>(() => {
    if (!network) return BLANK;
    const input = { ...BLANK };
    for (const key of Object.keys(BLANK) as (keyof NetworkInput)[]) (input as Record<string, unknown>)[key] = network[key];
    return input;
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cryptoAllowed, setCryptoAllowed] = useState(network?.cryptoAllowed ?? false);
  const [confirmCrypto, setConfirmCrypto] = useState(false);
  const [preview, setPreview] = useState<TargetPreview | null>(null);
  const credentials = useLoad(() => get<{ items: Credential[] }>("/credentials"), []);
  const snmp = (credentials.data?.items ?? []).filter((item) => item.kind === "snmp_v2c" || item.kind === "snmp_v3");
  const ssh = (credentials.data?.items ?? []).filter((item) => item.kind === "ssh");
  const gnmi = (credentials.data?.items ?? []).filter((item) => item.kind === "gnmi");
  const cloudCredentials = (credentials.data?.items ?? []).filter((item) => item.kind === form.kind);
  const provider = isController(form.kind) ? CONTROLLERS[form.kind].name : form.kind === "azure" ? "Azure" : form.kind === "gcp" ? "GCP" : "AWS";
  const isCloud = form.kind !== "devices";
  const controller = isController(form.kind) ? CONTROLLERS[form.kind] : null;
  const set = <K extends keyof NetworkInput>(key: K, value: NetworkInput[K]) => setForm((current) => ({ ...current, [key]: value }));

  useEffect(() => {
    if (!form.targets.trim() || isCloud) {
      setPreview(null);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      // The estimate (#108) uses the form as it is; a number being typed that is out of range falls back to the default.
      const within = (value: number, min: number, max: number) => (Number.isInteger(value) && value >= min && value <= max ? value : undefined);
      post<TargetPreview>("/networks/validate-targets", {
        targets: form.targets,
        exclusions: form.exclusions,
        snmpCredentials: Math.min(form.snmpCredentialIds.length, 64),
        snmpTimeoutMs: within(form.snmpTimeoutMs, 250, 30000),
        snmpRetries: within(form.snmpRetries, 0, 5),
        concurrency: within(form.concurrency, 1, 256),
      })
        .then(setPreview)
        .catch(() => setPreview(null));
    }, 400);
    return () => window.clearTimeout(timer);
  }, [form.targets, form.exclusions, form.snmpCredentialIds.length, form.snmpTimeoutMs, form.snmpRetries, form.concurrency, isCloud]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      // Sent only when it changes: an unchanged form neither authorizes again nor revokes.
      const crypto = !isCloud && cryptoAllowed !== (network?.cryptoAllowed ?? false) ? { cryptoAllowed } : {};
      // The nodes only where the form shows them: elsewhere they stay as they are.
      const body = { ...form, ...crypto, rescanOnMessages: !isCloud && form.rescanOnMessages, pollNodes: nodes && !isCloud ? form.pollNodes : undefined };
      if (network) await put(`/networks/${network.id}`, body);
      else await post("/networks", body);
      onSaved(form.name);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  // The same option for a network of devices and for a controller's; a cloud has no such hosts.
  const endpoints = (
    <fieldset>
      <legend>Endpoints</legend>
      <label className="check">
        <input type="checkbox" checked={form.collectEndpoints} onChange={(event) => set("collectEndpoints", event.target.checked)} />
        <span>Collect endpoints: the hosts on each switch&apos;s access ports</span>
      </label>
      <p className="muted small">
        {controller
          ? `Asks ${controller.name} for the wired clients it knows, with the port and the IP address of each. `
          : "Reads each switch's forwarding table over SNMP, SSH, or gNMI, however the switch is polled, and the ARP and IPv6 neighbor tables for the hosts' IP addresses. Ports with a neighbor, trunks, and port-channels are left out. "} MAC and IP addresses of people&apos;s computers and phones are personal data in some places: collect them only
        where you may. Settings says how many are kept and for how long.
      </p>
      {network?.collectEndpoints && !form.collectEndpoints ? (
        <Banner kind="warn">Saving deletes the endpoints already collected in this network.</Banner>
      ) : null}
    </fieldset>
  );

  return (
    <Modal title={network ? `Edit ${network.name}` : "Add network"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      <form onSubmit={submit} className="stack">
        <div className="form-grid">
          <Field label="Name">
            <input value={form.name} onChange={(event) => set("name", event.target.value)} required maxLength={80} />
          </Field>
          <Field
            label="Kind"
            hint={network ? "Fixed once the network is saved." : "Devices are polled with SNMP and SSH. A controller or a cloud account is read through its API."}
          >
            <select
              value={form.kind}
              disabled={!!network}
              onChange={(event) => setForm((current) => ({ ...current, kind: event.target.value as NetworkInput["kind"], cloudCredentialId: null, cloudScope: "", includeInstances: false }))}
            >
              <option value="devices">Devices (SNMP and SSH)</option>
              {CONTROLLER_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {CONTROLLERS[kind].option}
                </option>
              ))}
              <option value="aws">AWS account</option>
              <option value="azure">Azure subscriptions</option>
              <option value="gcp">GCP projects</option>
            </select>
          </Field>
          <Field
            label="Site"
            hint={controller ? `Given to devices found here. Empty gives each its ${controller.place}.` : isCloud ? `Given to resources found here. Empty gives each its ${form.kind === "azure" ? "Azure location" : form.kind === "gcp" ? "region or zone" : "region"}.` : "Given to devices found here. Shown in NerdGram."}
          >
            <input value={form.site} onChange={(event) => set("site", event.target.value)} maxLength={80} />
          </Field>
          <div className="wide">
            <Field label="Description">
              <input value={form.description} onChange={(event) => set("description", event.target.value)} maxLength={1000} />
            </Field>
          </div>
          {isCloud ? null : (
            <>
              <div className="wide">
                <Field
                  label="Targets"
                  hint={
                    preview
                      ? preview.errors.length
                        ? preview.errors.join(" ")
                        : `${preview.hostCount} address${preview.hostCount === 1 ? "" : "es"} to probe.`
                      : "One per line: an IPv4 block (/16 or smaller), an IPv6 block (/112 or smaller), a range (10.1.1.10-50), an address, or a host name (every address it resolves to is tried)."
                  }
                >
                  <textarea
                    value={form.targets}
                    onChange={(event) => set("targets", event.target.value)}
                    required
                    placeholder={"10.20.0.0/24\n10.20.1.1-10.20.1.20\nfd00:20::/120\ncore1.example.com"}
                  />
                </Field>
              </div>
              <div className="wide">
                <Field label="Exclusions" hint="Addresses or blocks never to probe, one per line.">
                  <textarea value={form.exclusions} onChange={(event) => set("exclusions", event.target.value)} rows={2} />
                </Field>
              </div>
            </>
          )}
        </div>

        {isCloud ? (
          <>
          <fieldset>
            <legend>{provider}</legend>
            <p className="muted small">
              {controller
                ? controller.reads
                : form.kind === "azure"
                ? "NerdPoll reads VNets, subnets, VPN and ExpressRoute gateways, connections, peering, Virtual WAN hubs, load balancers, firewalls, and private endpoints through Azure Resource Graph, with read-only queries. The service principal needs only the Reader role."
                : form.kind === "gcp"
                  ? "NerdPoll reads VPC networks, subnets, peering, Cloud Routers and their BGP sessions, HA and Classic VPN, VLAN attachments, and forwarding rules through the Compute Engine API, with list and get calls only. See the documentation for the custom role."
                  : "NerdPoll reads VPCs, subnets, gateways, transit gateways, VPNs, peering, load balancers, firewalls, and Direct Connect, with read-only calls. See the documentation for the IAM policy."}
            </p>
            <div className="form-grid">
              <Field label={`${provider} credential`}>
                <select
                  value={form.cloudCredentialId ?? ""}
                  onChange={(event) => set("cloudCredentialId", event.target.value ? Number(event.target.value) : null)}
                  required
                >
                  <option value="">Choose…</option>
                  {cloudCredentials.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </Field>
              <div className="wide">
                {controller ? (
                  <Field label={controller.scopes} hint={controller.scopeHint}>
                    <textarea value={form.cloudScope} onChange={(event) => set("cloudScope", event.target.value)} rows={3} spellCheck={false} placeholder={controller.scopeExample} />
                  </Field>
                ) : form.kind === "azure" ? (
                  <Field label="Subscriptions" hint="Optional. One subscription ID per line. Leave it empty to read every subscription the credential can read.">
                    <textarea
                      value={form.cloudScope}
                      onChange={(event) => set("cloudScope", event.target.value)}
                      rows={3}
                      spellCheck={false}
                      placeholder="00000000-0000-0000-0000-000000000000"
                    />
                  </Field>
                ) : form.kind === "gcp" ? (
                  <Field label="Projects" hint="One project ID per line, such as example-project. Read in this order. The service account needs NerdPoll's role in each.">
                    <textarea
                      value={form.cloudScope}
                      onChange={(event) => set("cloudScope", event.target.value)}
                      required
                      rows={3}
                      spellCheck={false}
                      placeholder={"example-project\nexample-shared-vpc"}
                    />
                  </Field>
                ) : (
                  <Field label="Regions" hint="One AWS region per line, such as us-east-1. Read in this order.">
                    <textarea
                      value={form.cloudScope}
                      onChange={(event) => set("cloudScope", event.target.value)}
                      required
                      rows={3}
                      placeholder={"us-east-1\neu-west-1"}
                    />
                  </Field>
                )}
              </div>
            </div>
            {cloudCredentials.length === 0 ? <p className="muted small">No {provider} credential yet. Add one on the Credentials page.</p> : null}
            {controller ? null : (
              <label className="check gap-top">
                <input type="checkbox" checked={form.includeInstances} onChange={(event) => set("includeInstances", event.target.checked)} />
                <span>{form.kind === "azure" ? "Include virtual machines" : form.kind === "gcp" ? "Include VM instances" : "Include EC2 instances"}</span>
              </label>
            )}
          </fieldset>
          {controller && !controller.hosts ? endpoints : null}
          </>
        ) : (
          <>
            {nodes ? <NodePicker nodes={nodes} selected={form.pollNodes} onChange={(ids) => set("pollNodes", ids)} /> : null}

            <fieldset>
              <legend>SNMP</legend>
              <p className="muted small">
                Tried in the order you tick them. The first that answers is used for the full poll. Leave them all off only for a network polled over SSH or gNMI
                alone.
              </p>
              <CredentialPicker items={snmp} selected={form.snmpCredentialIds} onChange={(ids) => set("snmpCredentialIds", ids)} />
              <div className="form-grid gap-top">
                <Field label="Port">
                  <input type="number" min={1} max={65535} value={form.snmpPort} onChange={(event) => set("snmpPort", Number(event.target.value))} />
                </Field>
                <Field label="Timeout (ms)">
                  <input
                    type="number"
                    min={250}
                    max={30000}
                    step={250}
                    value={form.snmpTimeoutMs}
                    onChange={(event) => set("snmpTimeoutMs", Number(event.target.value))}
                  />
                </Field>
                <Field label="Retries">
                  <input type="number" min={0} max={5} value={form.snmpRetries} onChange={(event) => set("snmpRetries", Number(event.target.value))} />
                </Field>
                <Field label="Hosts at once">
                  <input type="number" min={1} max={256} value={form.concurrency} onChange={(event) => set("concurrency", Number(event.target.value))} />
                </Field>
              </div>
              <ScanEstimate preview={preview} concurrency={form.concurrency} />
            </fieldset>

            <fieldset>
              <legend>SSH</legend>
              <p className="muted small">
                Read-only show, display, get, and print commands, chosen for the device&apos;s platform: Cisco IOS, IOS-XE, and NX-OS; Arista EOS; Juniper Junos;
                Huawei VRP; H3C or HPE Comware; Fortinet FortiOS; Palo Alto Networks PAN-OS; and MikroTik RouterOS. Other platforms get the Cisco-style commands.
              </p>
              <div className="form-grid">
                <Field label="SSH neighbors for SNMP devices">
                  <select value={form.sshMode} onChange={(event) => set("sshMode", event.target.value as NetworkInput["sshMode"])}>
                    <option value="off">Never</option>
                    <option value="fallback">When SNMP finds no neighbors</option>
                    <option value="always">Always, in addition to SNMP</option>
                  </select>
                </Field>
              </div>
              <label className="check gap-top">
                <input type="checkbox" checked={form.sshDiscovery} onChange={(event) => set("sshDiscovery", event.target.checked)} />
                <span>Poll devices that do not answer SNMP over SSH</span>
              </label>
              {form.sshDiscovery ? (
                <p className="muted small">
                  Each address that does not answer SNMP gets the SSH credentials below, in order. Use targets you trust: a password is sent to any address that
                  answers on port 22.
                </p>
              ) : null}
              {form.sshMode !== "off" || form.sshDiscovery || form.configBackups ? (
                <div className="gap-top">
                  <CredentialPicker items={ssh} selected={form.sshCredentialIds} onChange={(ids) => set("sshCredentialIds", ids)} />
                </div>
              ) : null}
            </fieldset>

            <fieldset>
              <legend>gNMI</legend>
              <p className="muted small">
                Reads OpenConfig over gNMI with Capabilities and Get only, never Set or Subscribe: the system, interfaces, LLDP, network instances (VRFs,
                VLANs, BGP and OSPF), and hardware. Encoded as JSON_IETF, or JSON where a device offers only that.
              </p>
              <div className="form-grid">
                <Field label="Use gNMI">
                  <select value={form.gnmiMode} onChange={(event) => set("gnmiMode", event.target.value as NetworkInput["gnmiMode"])}>
                    <option value="off">Never</option>
                    <option value="fallback">For devices that do not answer SNMP</option>
                    <option value="prefer">First, then SNMP for devices that do not answer gNMI</option>
                  </select>
                </Field>
                {form.gnmiMode !== "off" ? (
                  <Field label="gNMI port" hint="9339 is the port IANA assigned to gNMI. Some devices use 6030, 32767, 50051, or 57400.">
                    <input type="number" min={1} max={65535} value={form.gnmiPort} onChange={(event) => set("gnmiPort", Number(event.target.value))} />
                  </Field>
                ) : null}
              </div>
              {form.gnmiMode !== "off" ? (
                <div className="gap-top">
                  <CredentialPicker items={gnmi} selected={form.gnmiCredentialIds} onChange={(ids) => set("gnmiCredentialIds", ids)} />
                </div>
              ) : null}
            </fieldset>

            <fieldset>
              <legend>Neighbor crawl</legend>
              <label className="check">
                <input type="checkbox" checked={form.crawlNeighbors} onChange={(event) => set("crawlNeighbors", event.target.checked)} />
                <span>Also poll CDP, LLDP, and routing (OSPF, BGP, EIGRP, IS-IS) neighbors whose address is inside the crawl scope</span>
              </label>
              {form.crawlNeighbors ? (
                <div className="form-grid gap-top">
                  <p className="muted small wide">
                    A neighbor that reports no management address is looked up in the device&apos;s ARP table by its MAC address, then by name in DNS.
                  </p>
                  <div className="wide">
                    <Field
                      label="Crawl scope"
                      hint="Blocks a neighbor must be in. Empty means private address space only (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7)."
                    >
                      <textarea value={form.crawlScope} onChange={(event) => set("crawlScope", event.target.value)} rows={2} />
                    </Field>
                  </div>
                  <Field label="Hops from the targets">
                    <input type="number" min={1} max={5} value={form.crawlDepth} onChange={(event) => set("crawlDepth", Number(event.target.value))} />
                  </Field>
                </div>
              ) : null}
            </fieldset>

            {endpoints}

            <fieldset>
              <legend>Configuration backups</legend>
              <label className="check">
                <input type="checkbox" checked={form.configBackups} onChange={(event) => set("configBackups", event.target.checked)} />
                <span>Back up each device&apos;s configuration over SSH at every scan</span>
              </label>
              <p className="muted small">
                Signs in with the SSH credentials above, in order, and runs the platform&apos;s read-only command, such as <code>show running-config</code>. A
                configuration is kept, encrypted, only when it changed, and each change is in the device&apos;s history. Pages and diffs show its secrets as{" "}
                <code>&lt;masked&gt;</code>; only an administrator downloads it as the device printed it. The SSH user needs the privilege to read the
                configuration.
              </p>
              {network?.configBackups && !form.configBackups ? (
                <p className="muted small">Turning backups off keeps the backups already taken.</p>
              ) : null}
            </fieldset>

            <fieldset>
              <legend>Device messages</legend>
              <label className="check">
                <input type="checkbox" checked={form.rescanOnMessages} onChange={(event) => set("rescanOnMessages", event.target.checked)} />
                <span>Read a device again when it says that something changed</span>
              </label>
              <p className="muted small">
                An SNMP trap or a syslog message about a link, a neighbor, or the configuration starts a scan of the device that sent it, and of no other. NerdPoll
                keeps nothing of the message. It listens only while <Link to="/settings#messages">Device messages</Link> is on, and your devices have to send there.
              </p>
            </fieldset>
          </>
        )}

        <fieldset>
          <legend>Schedule</legend>
          <label className="check">
            <input type="checkbox" checked={form.scheduleEnabled} onChange={(event) => set("scheduleEnabled", event.target.checked)} />
            <span>Scan on a schedule</span>
          </label>
          {form.scheduleEnabled ? (
            <div className="form-grid gap-top">
              <Field label="How often">
                <select value={form.scheduleMinutes} onChange={(event) => set("scheduleMinutes", Number(event.target.value))}>
                  {(SCHEDULES.some((option) => option.value === form.scheduleMinutes)
                    ? SCHEDULES
                    : [...SCHEDULES, { value: form.scheduleMinutes, label: every(form.scheduleMinutes) }]
                  ).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          ) : null}
        </fieldset>

        <fieldset>
          <legend>Stale devices</legend>
          <label className="check">
            <input
              type="checkbox"
              checked={form.staleAfterDays > 0}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  staleAfterDays: event.target.checked ? 30 : 0,
                  omitStale: event.target.checked ? current.omitStale : false,
                }))
              }
            />
            <span>Mark a device stale when it stops answering</span>
          </label>
          {form.staleAfterDays > 0 ? (
            <div className="form-grid gap-top">
              <Field label="Stale after (days)" hint="Days since the device last answered SNMP or SSH. A device that still answers TCP is not stale.">
                <input type="number" min={1} max={3650} value={form.staleAfterDays} onChange={(event) => set("staleAfterDays", Number(event.target.value))} />
              </Field>
              <label className="check wide">
                <input type="checkbox" checked={form.omitStale} onChange={(event) => set("omitStale", event.target.checked)} />
                <span>Leave stale devices out of outputs</span>
              </label>
              <p className="muted small wide">
                NerdGram diagrams and HTTP feeds then leave out stale devices, their links, and the hybrid links that end on one, and a NetBox sync leaves them as NetBox has them.
                The topology export leaves them out only when a script asks for it.
              </p>
            </div>
          ) : null}
          <label className="check gap-top">
            <input
              type="checkbox"
              checked={form.removeAfterDays > 0}
              onChange={(event) => set("removeAfterDays", event.target.checked ? Math.max(90, form.staleAfterDays + 1) : 0)}
            />
            <span>Remove a device when it has not answered for longer</span>
          </label>
          {form.removeAfterDays > 0 ? (
            <div className="form-grid gap-top">
              <Field label="Remove after (days)" hint="More days than Stale after, so a device is stale first.">
                <input type="number" min={1} max={3650} value={form.removeAfterDays} onChange={(event) => set("removeAfterDays", Number(event.target.value))} />
              </Field>
              <div className="wide">
                <Banner kind="warn">
                  A completed scan deletes a device that has not answered for this many days, with its interfaces, neighbors, and endpoints. Its change
                  history keeps its name.
                </Banner>
              </div>
            </div>
          ) : null}
          <p className="muted small">Devices age only after a completed scan: a failed or cancelled scan changes nothing.</p>
        </fieldset>

        {!isCloud ? (
          <fieldset className="crypto-fieldset">
            <legend>Crypto inventory</legend>
            <label className="check">
              <input
                type="checkbox"
                checked={cryptoAllowed}
                onChange={(event) => {
                  if (event.target.checked) setConfirmCrypto(true);
                  else {
                    setCryptoAllowed(false);
                    set("cryptoScheduleEnabled", false);
                  }
                }}
              />
              <span>Allow crypto scans of this network&apos;s addresses</span>
            </label>
            <p className="muted small">
              A crypto scan connects to 61 TCP ports of each address, or more if you choose them below, and runs TLS handshakes to list versions, cipher suites, key exchange groups, and
              certificates (on mail, file, chat, directory, and database ports, after asking for STARTTLS), and reads each SSH server&apos;s algorithms and host keys. It is never part of a discovery scan: an administrator starts it from this network&apos;s row. It sends no exploit and logs in
              nowhere, but intrusion detection may flag it, so tell your security team first and have them allowlist this NerdPoll host.
            </p>
            {network?.cryptoAllowed && cryptoAllowed ? (
              <p className="small crypto-authorized">
                Allowed by <strong>{network.cryptoAuthorizedBy}</strong>, <When at={network.cryptoAuthorizedAt} />.
              </p>
            ) : null}
            {network?.cryptoAllowed && !cryptoAllowed ? (
              <Banner kind="warn">Saving revokes the authorization and cancels a running crypto scan of this network. What earlier scans found is kept.</Banner>
            ) : null}
            {cryptoAllowed ? <CryptoPortsFields form={form} set={set} /> : null}
          </fieldset>
        ) : null}

        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save network"}
          </button>
        </div>
      </form>
      {confirmCrypto ? (
        <ConfirmDialog
          title="Allow crypto scans"
          question={`I am authorized to scan the addresses of ${form.name || "this network"} for their cryptography, and the people who run them know it may set off intrusion detection. The audit log records that I allowed it.`}
          confirmLabel="Allow crypto scans"
          onConfirm={() => {
            setCryptoAllowed(true);
            setConfirmCrypto(false);
          }}
          onCancel={() => setConfirmCrypto(false)}
        />
      ) : null}
    </Modal>
  );
}

type SetField = <K extends keyof NetworkInput>(key: K, value: NetworkInput[K]) => void;

type TargetPreview = {
  hostCount: number;
  errors: string[];
  estimate: { addresses: number; perAddressSeconds: number; seconds: number; secondsAtMax: number } | null;
};

/** A scan that would take longer than this when nothing answers gets the hint to raise Hosts at once. */
const LONG_SCAN_SECONDS = 30 * 60;

/**
 * How long a discovery scan of the targets takes at most (#108): what an address that answers nothing costs
 * (each SNMP credential's timeouts, then the TCP probe), and the scan at this many hosts at once.
 */
function ScanEstimate({ preview, concurrency }: { preview: TargetPreview | null; concurrency: number }) {
  const estimate = preview?.estimate;
  if (!estimate) return null;
  const long = estimate.seconds > LONG_SCAN_SECONDS && concurrency < 256 && estimate.secondsAtMax < estimate.seconds;
  return (
    <div className="crypto-plan crypto-estimate scan-estimate" aria-live="polite" aria-label="Discovery scan estimate">
      <p className="small crypto-estimate-lead">A discovery scan of these targets, when nothing answers:</p>
      <div className="crypto-plan-numbers">
        <div>
          <strong>{estimate.addresses.toLocaleString()}</strong>
          <span>address{estimate.addresses === 1 ? "" : "es"}</span>
        </div>
        <div>
          <strong>{estimate.perAddressSeconds.toLocaleString()} s</strong>
          <span>for each that answers nothing</span>
        </div>
        <div>
          <strong>{scanEstimate(estimate.seconds, 1)}</strong>
          <span>at most, {Number.isInteger(concurrency) ? concurrency : 32} at once</span>
        </div>
      </div>
      {long ? (
        <p className="muted small">
          Raise <strong>Hosts at once</strong> for a range this large: at 256 it takes {scanEstimate(estimate.secondsAtMax, 1)}. Addresses that answer are read as they are found; neighbors the crawl follows add to it.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The ports a crypto scan tries, what a scan of every target address would send on them, and the crypto scan
 * schedule (#92). The estimate is counted by the server from the form as it is, before it is saved.
 */
function CryptoPortsFields({ form, set }: { form: NetworkInput; set: SetField }) {
  const [estimate, setEstimate] = useState<CryptoEstimate | null>(null);
  useEffect(() => {
    if (!form.targets.trim()) {
      setEstimate(null);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      post<CryptoEstimate>("/networks/crypto-estimate", { targets: form.targets, exclusions: form.exclusions, portTier: form.cryptoPortTier, customPorts: form.cryptoCustomPorts, udp: form.cryptoUdp })
        .then(setEstimate)
        .catch(() => setEstimate(null));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [form.targets, form.exclusions, form.cryptoPortTier, form.cryptoCustomPorts, form.cryptoUdp]);
  const wide = estimate && !estimate.error && (form.cryptoPortTier === "all" || (form.cryptoPortTier === "custom" && estimate.ports >= WIDE_PORTS));
  return (
    <div className="crypto-ports stack">
      <fieldset className="scope-choice">
        <legend>Ports to scan</legend>
        {PORT_TIERS.map((option) => (
          <label key={option.value} className={`scope-option${form.cryptoPortTier === option.value ? " selected" : ""}`}>
            <input type="radio" name="crypto-port-tier" value={option.value} checked={form.cryptoPortTier === option.value} onChange={() => set("cryptoPortTier", option.value)} />
            <span>
              <strong>{option.title}</strong>
              <span className="muted small">{option.detail}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {form.cryptoPortTier === "custom" ? (
        <Field label="Ports and ranges" hint="Separate them with commas, such as 8000-8100, 9999. Up to 4,096 ports; more takes All ports.">
          <input value={form.cryptoCustomPorts} onChange={(event) => set("cryptoCustomPorts", event.target.value)} placeholder="8000-8100, 9999" maxLength={2000} spellCheck={false} className="mono" />
        </Field>
      ) : null}
      <label className={`scope-option udp-option${form.cryptoUdp ? " selected" : ""}`}>
        <input type="checkbox" checked={form.cryptoUdp} onChange={(event) => set("cryptoUdp", event.target.checked)} />
        <span>
          <strong>Also probe UDP (IKEv2 on 500 and 4500, DTLS on 4433, 3391, and 5684, QUIC on 443 and 853)</strong>
          <span className="muted small">
            Reads what VPN gateways take in IKE, and what DTLS and QUIC services offer. NerdPoll stops at the gateway&apos;s first answer and never sends IKE_AUTH, but
            gateways log each probe as a failed negotiation: tell the people who run them first.
          </span>
        </span>
      </label>
      <div className="crypto-plan crypto-estimate" aria-live="polite" aria-label="Crypto scan estimate">
        {!form.targets.trim() ? (
          <span className="muted small">Enter the network&apos;s targets to see what a crypto scan sends.</span>
        ) : !estimate ? (
          <span className="muted small">Counting…</span>
        ) : estimate.error ? (
          <Banner kind="warn">{estimate.error}</Banner>
        ) : (
          <>
            <p className="small crypto-estimate-lead">A crypto scan of every target address:</p>
            <div className="crypto-plan-numbers">
              <div>
                <strong>{estimate.addresses.toLocaleString()}</strong>
                <span>address{estimate.addresses === 1 ? "" : "es"}</span>
              </div>
              <div>
                <strong>{estimate.ports.toLocaleString()}</strong>
                <span>TCP ports each</span>
              </div>
              <div>
                <strong>{estimate.connections.toLocaleString()}</strong>
                <span>connections at least</span>
              </div>
              {estimate.udpPorts > 0 ? (
                <div className="udp-count">
                  <strong>{estimate.datagrams.toLocaleString()}</strong>
                  <span>
                    UDP datagrams at most, {estimate.udpPorts} ports each
                  </span>
                </div>
              ) : null}
              <div>
                <strong>{scanEstimate(estimate.connections + estimate.datagrams, estimate.perSecond)}</strong>
                <span>at {estimate.perSecond} a second</span>
              </div>
            </div>
            {estimate.tooMany ? <Banner kind="warn">That is more than 65,536 addresses, the most one crypto scan takes. Scan the discovered devices only, or split the targets.</Banner> : null}
            {wide ? (
              <Banner kind="warn">
                {form.cryptoPortTier === "all" ? "All ports tries every TCP port" : `This range tries ${estimate.ports.toLocaleString()} ports`} on each address: about {compactCount(estimate.connections)} connections,{" "}
                {scanEstimate(estimate.connections, estimate.perSecond)} at {estimate.perSecond} a second. Intrusion detection will see a port scan, so tell your security team first. Scanning the discovered devices only sends less.
              </Banner>
            ) : null}
          </>
        )}
      </div>
      <label className="check">
        <input type="checkbox" checked={form.cryptoScheduleEnabled} onChange={(event) => set("cryptoScheduleEnabled", event.target.checked)} />
        <span>Run crypto scans on a schedule</span>
      </label>
      {form.cryptoScheduleEnabled ? (
        <div className="form-grid">
          <Field label="Crypto scan frequency">
            <select value={form.cryptoScheduleMinutes} onChange={(event) => set("cryptoScheduleMinutes", Number(event.target.value))}>
              {(CRYPTO_SCHEDULES.some((option) => option.value === form.cryptoScheduleMinutes)
                ? CRYPTO_SCHEDULES
                : [...CRYPTO_SCHEDULES, { value: form.cryptoScheduleMinutes, label: every(form.cryptoScheduleMinutes) }]
              ).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Crypto scan addresses">
            <select value={form.cryptoScheduleScope} onChange={(event) => set("cryptoScheduleScope", event.target.value as CryptoScope)}>
              <option value="devices">Discovered devices</option>
              <option value="all">Every target address</option>
            </select>
          </Field>
          <p className="muted small wide">
            On its own schedule, apart from discovery: it waits while a discovery scan of this network runs, and never starts while another crypto scan of it is
            queued or running. Each is in the audit log and on Crypto inventory&apos;s Crypto scans tab, with what changed since the scan before.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** 16,645,890 → "16.6 million"; 427 → "427". */
function compactCount(count: number): string {
  if (count >= 1_000_000) return `${(Math.floor(count / 100_000) / 10).toLocaleString()} million`;
  return count.toLocaleString();
}

const SCOPES: { value: CryptoScope; title: string; detail: string }[] = [
  { value: "devices", title: "Discovered devices", detail: "The management address of each device the network's scans polled over SNMP or SSH. Its name is sent as the TLS server name." },
  { value: "all", title: "Every target address", detail: "Every address in the network's targets, less its exclusions, whether a discovery scan found a device there or not." },
];

/** Start a crypto scan of a network (#88): choose what it covers, see how much it sends, then start it. */
function CryptoScanDialog({ network, perSecond, onClose }: { network: Network; perSecond: number; onClose: () => void }) {
  const navigate = useNavigate();
  const [scope, setScope] = useState<CryptoScope>("devices");
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  const plan = useLoad(() => get<CryptoPlan>(`/networks/${network.id}/crypto-plan${query({ scope })}`), [network.id, scope]);
  const start = () =>
    run(async () => {
      setError("");
      try {
        const res = await post<{ scan: CryptoScan; alreadyRunning: boolean }>(`/networks/${network.id}/crypto-scan`, { scope });
        navigate(`/crypto?tab=scans&scan=${res.scan.id}`);
      } catch (failure) {
        setError(errorText(failure));
      }
    });
  const p = plan.data;
  return (
    <Modal title={`Crypto scan of ${network.name}`} onClose={onClose}>
      <Banner>{error || plan.error}</Banner>
      <div className="stack">
        <fieldset className="scope-choice">
          <legend>What to scan</legend>
          {SCOPES.map((option) => (
            <label key={option.value} className={`scope-option${scope === option.value ? " selected" : ""}`}>
              <input type="radio" name="crypto-scope" value={option.value} checked={scope === option.value} onChange={() => setScope(option.value)} />
              <span>
                <strong>{option.title}</strong>
                <span className="muted small">{option.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="crypto-plan" aria-live="polite">
          {!p ? (
            <span className="muted">Counting…</span>
          ) : p.error ? (
            <Banner kind="warn">{p.error}</Banner>
          ) : (
            <>
              <div className="crypto-plan-numbers">
                <div>
                  <strong>{p.addresses}</strong>
                  <span>address{p.addresses === 1 ? "" : "es"}</span>
                </div>
                <div>
                  <strong>{p.ports}</strong>
                  <span>TCP ports each</span>
                </div>
                <div>
                  <strong>{p.connections.toLocaleString()}</strong>
                  <span>connections at least</span>
                </div>
                {p.udpPorts > 0 ? (
                  <div className="udp-count">
                    <strong>{p.datagrams.toLocaleString()}</strong>
                    <span>UDP datagrams at most, {p.udpPorts} ports each</span>
                  </div>
                ) : null}
                <div>
                  <strong>{scanEstimate(p.connections + p.datagrams, perSecond)}</strong>
                  <span>at {perSecond} a second</span>
                </div>
              </div>
              <p className="muted small">
                Ports: <strong>{tierTitle(p.portTier)}</strong>, as the network&apos;s settings choose. Each open
                port that speaks TLS gets up to a few dozen more handshakes to list what it accepts, and each SSH server one more connection per host key type. The
                rate and limits are on Settings.
                {p.udpPorts > 0 ? " UDP is on: IKE_SA_INIT to 500 and 4500, which VPN gateways log as failed negotiations, DTLS ClientHellos to 4433, 3391, and 5684, and QUIC openings to 443 and 853." : ""}
              </p>
              {p.portTier === "all" || p.ports >= WIDE_PORTS ? (
                <Banner kind="warn">
                  This scan tries {p.ports.toLocaleString()} TCP ports on each address: about {compactCount(p.connections)} connections,{" "}
                  {scanEstimate(p.connections, perSecond)} at {perSecond} a second. Intrusion detection will see a port scan, so tell your security team first.
                </Banner>
              ) : null}
            </>
          )}
        </div>
        <Banner kind="info">
          Only TCP connects, TLS handshakes (after STARTTLS where a service needs it, with no login or message), and SSH openings that name NerdPoll and end before login are sent
          {network.cryptoUdp ? ", and over UDP the first message of IKE (never IKE_AUTH), DTLS ClientHellos, and QUIC openings up to the server's certificate," : ","} {cryptoFrom(p?.nodes ?? [])}.
          Nothing is spoofed, hidden, or randomized, so your security tools see the scan plainly.
        </Banner>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || !p || !!p.error} onClick={() => void start()}>
            {busy ? "Starting…" : "Start crypto scan"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
