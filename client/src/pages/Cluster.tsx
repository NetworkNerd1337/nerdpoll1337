import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { AgentsCard } from "../components/AgentsCard";
import { ClusterFabric } from "../components/ClusterFabric";
import { HttpsCard } from "../components/HttpsCard";
import { NodeGlyph } from "../components/NodeGlyph";
import { Banner, ConfirmButton, CopyButton, Dash, DownloadLink, Empty, Field, Modal, PageHead, Pager, useBusy, When } from "../components/ui";
import { del, errorText, get, patch, post, put } from "../lib/api";
import { replaceInDocker, replaceOnSwitch } from "../lib/agents";
import { NODE_STATE, comparisonText, contactText, copyQuestion, copyText, dockerMaster, dockerSlave, haNote, jobsText, nowText, onlineText, removeQuestion, roleText, skewText, tokenIsForMaster } from "../lib/cluster";
import { usePaged } from "../lib/paging";
import { useSession } from "../lib/session";
import type { AgentFile, ClusterNode, ClusterStatus } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Message = { kind: "ok" | "error" | "warn"; text: string } | null;

/** Distributed nodes (#162): what this NerdPoll is among the others, and on the master, every node. */
export function ClusterPage() {
  const { isClusterAdmin: isAdmin, nodeRole, refresh } = useSession();
  const { data, error, setData } = useLoad(() => get<ClusterStatus>("/cluster"), [], 3000);
  const [message, setMessage] = useState<Message>(null);
  // The role can change under the page: a node that joins by itself, from NERDPOLL_JOIN.
  const role = data?.role;
  useEffect(() => {
    if (role && role !== nodeRole) void refresh();
  }, [role, nodeRole, refresh]);

  const done = (status: ClusterStatus, text: string) => {
    setData(status);
    setMessage({ kind: status.note ? "warn" : "ok", text: status.note ? `${text} ${status.note}` : text });
  };
  const failed = (failure: unknown) => setMessage({ kind: "error", text: errorText(failure) });

  return (
    <>
      <PageHead
        title="Cluster"
        docs="cluster"
        lead="Several NerdPolls working as one, for networks too large or too spread out for a single poller. The master holds the inventory; slaves do its polling and send it what they read. An HA master keeps a copy, and takes over when the master is gone."
      />
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!data ? (
        error ? null : <Empty>Loading the cluster…</Empty>
      ) : data.role === "standalone" ? (
        <Standalone status={data} isAdmin={isAdmin} onDone={done} onStart={() => setMessage(null)} />
      ) : data.role === "slave" ? (
        <Slave status={data} isAdmin={isAdmin} onDone={done} onFailed={failed} />
      ) : data.role === "standby" ? (
        <Standby status={data} isAdmin={isAdmin} onDone={done} onFailed={failed} />
      ) : (
        <Master status={data} isAdmin={isAdmin} onDone={done} onFailed={failed} />
      )}
      {/* Each node has its own certificate, and these have no settings page to put it on. */}
      {isAdmin && (role === "slave" || role === "standby") ? <HttpsCard on="cluster" /> : null}
    </>
  );
}

type Done = (status: ClusterStatus, text: string) => void;

// --- standalone -----------------------------------------------------------------

function Standalone({ status, isAdmin, onDone, onStart }: { status: ClusterStatus; isAdmin: boolean; onDone: Done; onStart: () => void }) {
  return (
    <>
      <section className="card cluster-now" aria-label="This node">
        <span className="cluster-glyph" aria-hidden="true">
          <NodeGlyph role="standalone" />
        </span>
        <div>
          <h2>This NerdPoll works on its own</h2>
          <p className="muted">
            It polls every network itself and keeps its own inventory. That is enough for most sites. Add nodes when one machine cannot finish its scans in time, or when some
            networks can only be reached from another place.
          </p>
        </div>
      </section>
      {status.joining ? (
        <Banner kind="info">
          Joining the cluster at <span className="mono">{status.joining.addresses.join(", ")}</span>, from <span className="mono">NERDPOLL_JOIN</span>.
          {status.joining.error ? ` ${status.joining.error}` : ""}
        </Banner>
      ) : null}
      {isAdmin ? (
        <div className="grid-2 cluster-choices">
          <MasterForm status={status} onDone={onDone} onStart={onStart} />
          <JoinForm status={status} onDone={onDone} onStart={onStart} />
        </div>
      ) : null}
    </>
  );
}

function MasterForm({ status, onDone, onStart }: { status: ClusterStatus; onDone: Done; onStart: () => void }) {
  const [clusterName, setClusterName] = useState(status.restored?.name ?? "NerdPoll");
  const [nodeName, setNodeName] = useState(status.defaults.nodeName);
  const [address, setAddress] = useState(() => suggestedAddress(status.defaults.port));
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const save = submit(async () => {
    setError("");
    onStart();
    try {
      onDone(await post<ClusterStatus>("/cluster/master", { clusterName, nodeName, address }), `${nodeName} is now the master of ${clusterName}. Add the other nodes from here.`);
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <section className="card" aria-labelledby="make-master">
      <h2 id="make-master">Make this the master</h2>
      <p className="muted small">It keeps its networks, devices, and settings, and other nodes can then join it.</p>
      {status.restored ? (
        <Banner kind="info">
          This database holds the cluster {status.restored.name}
          {status.restored.slaves ? `, with ${status.restored.slaves} slave${status.restored.slaves === 1 ? "" : "s"}` : ""}. Make this the master, at the address the last one
          had, and the slaves come back to it by themselves.
        </Banner>
      ) : null}
      <Banner>{error}</Banner>
      <form onSubmit={save} className="stack">
        <Field label="Cluster name">
          <input value={clusterName} onChange={(event) => setClusterName(event.target.value)} required maxLength={60} />
        </Field>
        <Field label="This node's name">
          <input value={nodeName} onChange={(event) => setNodeName(event.target.value)} required maxLength={60} />
        </Field>
        <Field
          label="Address for the other nodes"
          hint={
            <>
              A name or an IP address every other node can reach, on any subnet. The cluster port, <span className="mono">{status.defaults.port}</span> over TCP, must be open to
              them.
            </>
          }
        >
          <input value={address} onChange={(event) => setAddress(event.target.value)} required maxLength={300} placeholder={`poller1.example.com:${status.defaults.port}`} spellCheck={false} />
        </Field>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Opening the cluster port…" : "Make this the master"}
          </button>
        </div>
      </form>
    </section>
  );
}

/** The host this page was opened by is often the one other nodes can use too, unless it is this machine's own loopback. */
function suggestedAddress(port: number): string {
  const host = window.location.hostname;
  if (/^(localhost|127\.|\[?::1)/.test(host)) return "";
  return `${host}:${port}`;
}

function JoinForm({ status, onDone, onStart }: { status: ClusterStatus; onDone: Done; onStart: () => void }) {
  const [token, setToken] = useState("");
  const [nodeName, setNodeName] = useState(status.defaults.nodeName);
  const [address, setAddress] = useState(() => status.defaults.address || suggestedAddress(status.defaults.port));
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const asMaster = tokenIsForMaster(token);
  const save = submit(async () => {
    setError("");
    onStart();
    try {
      const next = await post<ClusterStatus>("/cluster/join", { token, nodeName, ...(asMaster ? { address } : {}) });
      onDone(next, `Joined ${next.cluster?.name ?? "the cluster"} as ${next.node?.name ?? nodeName}.`);
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <section className="card" aria-labelledby="join-cluster">
      <h2 id="join-cluster">Join a cluster</h2>
      <p className="muted small">
        This node becomes a slave, or the HA master. On the master, open <strong>Cluster</strong>, choose <strong>Add a node</strong>, and paste the token here.
      </p>
      <Banner>{error}</Banner>
      <form onSubmit={save} className="stack">
        <Field label="Join token" hint="It starts with npj_ and works once.">
          <textarea value={token} onChange={(event) => setToken(event.target.value)} required maxLength={4000} rows={3} spellCheck={false} autoComplete="off" />
        </Field>
        <Field label="This node's name">
          <input value={nodeName} onChange={(event) => setNodeName(event.target.value)} required maxLength={60} />
        </Field>
        {asMaster ? (
          <>
            <Field label="Address for the other nodes" hint={<>The token is for the HA master. The other nodes must reach it here, on TCP port <span className="mono">{status.defaults.port}</span>.</>}>
              <input value={address} onChange={(event) => setAddress(event.target.value)} required maxLength={300} placeholder={`poller2.example.com:${status.defaults.port}`} spellCheck={false} />
            </Field>
            <Banner kind="warn">
              The master&apos;s database replaces this node&apos;s, users included. What it holds now is kept in the file before-joining.db in its data folder. You are then signed
              out: sign in with your account on the master.
            </Banner>
          </>
        ) : (
          <p className="muted small cluster-fine">
            Networks and devices already on this node stay in its database, but it stops scanning them and sends nothing out while it is a slave. They come back when it leaves the
            cluster.
          </p>
        )}
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Joining…" : asMaster ? "Join as the HA master" : "Join as a slave"}
          </button>
        </div>
      </form>
    </section>
  );
}

// --- slave ----------------------------------------------------------------------

/** How a slave or an HA master stands with its master. Before the first call is answered, it is only connecting. */
function Contact({ master }: { master: NonNullable<ClusterStatus["master"]> }) {
  const { label, pill } = contactText(master);
  return <span className={`pill ${pill}`}>{label}</span>;
}

function Slave({ status, isAdmin, onDone, onFailed }: { status: ClusterStatus; isAdmin: boolean; onDone: Done; onFailed: (failure: unknown) => void }) {
  const master = status.master!;
  const leave = async () => {
    try {
      onDone(await post<ClusterStatus>("/cluster/leave"), "This node left the cluster and works on its own again.");
    } catch (failure) {
      onFailed(failure);
    }
  };
  return (
    <section className="card" aria-labelledby="slave-state">
      <div className="cluster-now cluster-now-slave">
        <span className="cluster-glyph" aria-hidden="true">
          <NodeGlyph role="slave" />
        </span>
        <div>
          <h2 id="slave-state">
            {status.node?.name} is a slave of {master.name}
          </h2>
          <p className="muted">
            It polls what the master asks and sends back what it reads. Networks, devices, credentials, and settings are on the master: open NerdPoll there to work with them.
          </p>
        </div>
      </div>
      {master.removed ? (
        <Banner kind="warn">The master removed this node from the cluster, so it gets no more work. Leave the cluster to use this NerdPoll on its own, or to join again.</Banner>
      ) : null}
      <dl className="cluster-facts">
        <div>
          <dt>Cluster</dt>
          <dd>{status.cluster?.name}</dd>
        </div>
        <div>
          <dt>Connection to the master</dt>
          <dd>
            <Contact master={master} />
          </dd>
        </div>
        <div>
          <dt>Master's address</dt>
          <dd className="mono">{master.address}</dd>
        </div>
        <div>
          <dt>Last contact</dt>
          <dd>
            <When at={master.lastContactAt} />
          </dd>
        </div>
        <div>
          <dt>Now</dt>
          <dd>{jobsText(status.jobs)}</dd>
        </div>
      </dl>
      {!master.reachable && !master.removed && master.error ? <Banner>{`${master.error} This node keeps trying.`}</Banner> : null}
      {master.removed || status.masters.length === 0 ? null : <ClusterFabric status={status} />}
      {isAdmin ? (
        <div className="form-actions cluster-actions">
          <ConfirmButton
            label="Leave the cluster"
            className="btn btn-danger"
            question={`Take ${status.node?.name} out of ${status.cluster?.name}? It works on its own again, with the networks and devices it had before it joined.`}
            onConfirm={leave}
          />
        </div>
      ) : null}
    </section>
  );
}

// --- the HA master (#165) ---------------------------------------------------------

function Standby({ status, isAdmin, onDone, onFailed }: { status: ClusterStatus; isAdmin: boolean; onDone: Done; onFailed: (failure: unknown) => void }) {
  const master = status.master!;
  const ha = status.ha!;
  const copy = copyText(ha);
  const name = status.node?.name ?? "This node";
  const act = async (path: string, text: string) => {
    try {
      onDone(await post<ClusterStatus>(path), text);
    } catch (failure) {
      onFailed(failure);
    }
  };
  return (
    <>
      <section className="card" aria-labelledby="standby-state">
        <div className="cluster-now cluster-now-slave">
          <span className="cluster-glyph" aria-hidden="true">
            <NodeGlyph role="master" />
          </span>
          <div>
            <h2 id="standby-state">
              {name} is the HA master, behind {master.name}
            </h2>
            <p className="muted">It copies every change {master.name} makes, scans nothing, and sends nothing out. When {master.name} is gone, it takes over, and the slaves follow it.</p>
          </div>
        </div>
        {master.removed ? (
          <Banner kind="warn">{master.name} removed this node from the cluster, so it copies nothing more. Leave the cluster to use this NerdPoll on its own, or to join again.</Banner>
        ) : null}
        <dl className="cluster-facts">
          <div>
            <dt>Cluster</dt>
            <dd>{status.cluster?.name}</dd>
          </div>
          <div>
            <dt>Its copy</dt>
            <dd>
              <span className={`pill ${copy.pill}`}>{copy.label}</span>
            </dd>
          </div>
          <div>
            <dt>Connection to the master</dt>
            <dd>
              <Contact master={master} />
            </dd>
          </div>
          <div>
            <dt>Master&apos;s address</dt>
            <dd className="mono">{master.address}</dd>
          </div>
          <div>
            <dt>Last contact</dt>
            <dd>
              <When at={master.lastContactAt} />
            </dd>
          </div>
        </dl>
        {ha.problem && ha.problem !== master.error && !master.removed ? <Banner>{`${ha.problem} This node keeps trying.`}</Banner> : null}
        {!master.reachable && !master.removed && master.error ? <Banner>{`${master.error} This node keeps trying.`}</Banner> : null}
        {ha.takeover?.note && !master.removed ? (
          <Banner kind="warn">
            {ha.takeover.note}
            {ha.takeover.inSeconds !== null ? ` This node takes over in ${ha.takeover.inSeconds} seconds.` : " An administrator can take over here."}
          </Banner>
        ) : null}
        {status.listener && !status.listener.open ? <Banner>{`The cluster port is closed: ${status.listener.error || "it is opening."} The other nodes cannot reach this one.`}</Banner> : null}
        {isAdmin ? (
          <div className="form-actions">
            <ConfirmButton
              label="Leave the cluster"
              className="btn btn-danger"
              question={`Take ${name} out of ${status.cluster?.name}? It keeps its copy of the inventory and works on its own, with every schedule and output turned off.`}
              onConfirm={() => act("/cluster/leave", "This node left the cluster and works on its own again.")}
            />
            {master.removed ? null : (
              <ConfirmButton
                label="Copy again"
                className="btn"
                disabled={!master.reachable || ha.copy === "copying"}
                question={copyQuestion(name, master.name)}
                onConfirm={() => act("/cluster/copy", `${name} takes a whole new copy now.`)}
              />
            )}
            {master.removed ? null : (
              <ConfirmButton
                label="Take over"
                className="btn btn-primary"
                disabled={master.reachable || ha.copy === "copying"}
                question={`Make ${name} the master now? Do this only when ${master.name} is stopped or cut off for good reason: what it did after its last contact is not in this copy. When it comes back, it becomes the HA master.`}
                onConfirm={() => act("/cluster/takeover", `${name} is the master now.`)}
              />
            )}
          </div>
        ) : null}
        {isAdmin && master.reachable && !master.removed ? <p className="muted small cluster-fine cluster-end">While {master.name} answers, use Switch over there: it hands over without losing a change.</p> : null}
      </section>
      {status.nodes.length ? (
        <section className="card" aria-labelledby="cluster-name">
          <h2 id="cluster-name">{status.cluster?.name}</h2>
          <p className="muted small cluster-sub">The nodes and their connections, as {master.name} last told this one.</p>
          <ClusterFabric status={status} />
          <NodeList nodes={status.nodes} tile={(node) => <NodeTile key={node.id} node={node} actions={null} />} empty="No slave yet." />
        </section>
      ) : null}
    </>
  );
}

/** On the master: the HA master, or how to add one. */
function HaCard({ status, isAdmin, canAdd, onAdd, act }: { status: ClusterStatus; isAdmin: boolean; canAdd: boolean; onAdd: () => void; act: (action: () => Promise<ClusterStatus>, text: string) => Promise<void> }) {
  const { ha } = status;
  const name = status.node?.name ?? "This node";
  // What was just chosen shows at once, until the server has answered.
  const [choosing, setChoosing] = useState<boolean | null>(null);
  const choose = async (autoTakeover: boolean) => {
    setChoosing(autoTakeover);
    await act(() => put<ClusterStatus>("/cluster/ha", { autoTakeover }), autoTakeover ? `${ha?.standby} now takes over by itself.` : `${ha?.standby} now waits for an administrator.`);
    setChoosing(null);
  };
  if (!ha) {
    return (
      <section className="card" aria-labelledby="ha-title">
        <div className="spread">
          <div>
            <h2 id="ha-title">High availability</h2>
            <p className="muted small cluster-sub">
              This cluster has one master: when it is gone, nothing is scanned until it is back. An HA master keeps a copy about a second old, and takes over.
            </p>
          </div>
          {isAdmin ? (
            <button type="button" className="btn" onClick={onAdd} disabled={!canAdd}>
              Add an HA master
            </button>
          ) : null}
        </div>
      </section>
    );
  }
  const copy = copyText(ha);
  const note = haNote(status.nodes, ha.standby);
  return (
    <section className="card" aria-labelledby="ha-title">
      <div className="card-head">
        <div>
          <h2 id="ha-title">High availability</h2>
          <p className="muted small cluster-sub">
            {ha.problem ? "" : `${ha.standby} takes over when ${name} is gone. `}
            {copy.detail}
          </p>
        </div>
        <span className={`pill ${copy.pill}`}>{copy.label}</span>
      </div>
      {ha.problem ? <Banner kind="warn">{ha.problem}</Banner> : null}
      {note ? <p className="muted small cluster-ha-note">{note}</p> : null}
      <Comparison ha={ha} />
      <label className="check cluster-auto">
        <input
          type="checkbox"
          checked={choosing ?? ha.autoTakeover}
          disabled={!isAdmin || choosing !== null}
          onChange={(event) => void choose(event.target.checked)}
        />
        <span>
          <strong>Take over by itself</strong>
          <span className="muted small">
            After 30 seconds without {name}, when a slave confirms that it is gone. Off: an administrator chooses <strong>Take over</strong> on {ha.standby}.
          </span>
        </span>
      </label>
      {isAdmin ? (
        <div className="form-actions cluster-actions">
          <button type="button" className="btn" disabled={ha.copy !== "in_step" || ha.comparison?.running} onClick={() => void act(() => post<ClusterStatus>("/cluster/compare"), `Comparing the copy on ${ha.standby} with this one.`)}>
            {ha.comparison?.running ? "Comparing…" : "Compare the copies"}
          </button>
          <ConfirmButton
            label="Copy again"
            className="btn"
            disabled={ha.copy === "offline" || ha.copy === "copying"}
            question={copyQuestion(ha.standby, name)}
            onConfirm={() => act(() => post<ClusterStatus>("/cluster/copy"), `${ha.standby} takes a whole new copy now.`)}
          />
          <ConfirmButton
            label="Switch over"
            className="btn"
            disabled={ha.copy !== "in_step"}
            question={`Make ${ha.standby} the master, and ${name} the HA master? Use it before you update or restart this machine. Scans under way go on there, and no change is lost.`}
            onConfirm={() => act(() => post<ClusterStatus>("/cluster/switchover"), `${ha.standby} is the master now.`)}
          />
        </div>
      ) : null}
    </section>
  );
}

/** What the last comparison of the two copies found (#313). */
function Comparison({ ha }: { ha: NonNullable<ClusterStatus["ha"]> }) {
  const found = ha.comparison;
  if (!found || (!found.running && !found.at)) return null;
  const { kind, text } = comparisonText(found, ha.standby);
  return (
    <div className={`cluster-compared cluster-compared-${kind}`} role="status">
      <div className="cluster-compared-head">
        <strong>{text}</strong>
        {found.running ? null : (
          <span className="muted small">
            <When at={found.at} prefix="Compared" />
          </span>
        )}
      </div>
      {!found.running && found.differ.length ? (
        <>
          <ul className="cluster-differ">
            {found.differ.slice(0, 12).map((each) => (
              <li key={each.table}>
                <span className="mono">{each.table}</span>
                <span className="muted small">
                  {each.here === each.there ? `${each.here.toLocaleString()} rows in both, with other values` : `${each.here.toLocaleString()} rows here, ${each.there.toLocaleString()} there`}
                </span>
              </li>
            ))}
          </ul>
          {found.differ.length > 12 ? <p className="muted small cluster-fine">And {found.differ.length - 12} more.</p> : null}
          <p className="small cluster-fine">Choose Copy again to replace the copy on {ha.standby} with a new one.</p>
        </>
      ) : null}
    </div>
  );
}

/** Every node: the masters first, then the slaves. */
function NodeList({ nodes, tile, empty }: { nodes: ClusterNode[]; tile: (node: ClusterNode) => ReactNode; empty: string }) {
  const masters = nodes.filter((node) => node.role === "master").sort((a, b) => Number(b.active) - Number(a.active));
  const slaves = nodes.filter((node) => node.role === "slave");
  const paged = usePaged(slaves, "");
  return (
    <div className="cluster-lists">
      <ul className="cluster-tier" aria-label="Masters">
        {masters.map(tile)}
      </ul>
      {slaves.length ? (
        <ul className="cluster-tier" aria-label="Slaves">
          {paged.shown.map(tile)}
        </ul>
      ) : (
        <Empty>{empty}</Empty>
      )}
      <Pager state={paged.state} total={paged.total} label="Slave pages" />
    </div>
  );
}

// --- master ---------------------------------------------------------------------

function Master({ status, isAdmin, onDone, onFailed }: { status: ClusterStatus; isAdmin: boolean; onDone: Done; onFailed: (failure: unknown) => void }) {
  const { user } = useSession();
  const [adding, setAdding] = useState<"slave" | "master" | null>(null);
  const [replacing, setReplacing] = useState<ClusterNode | null>(null);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState<ClusterNode | null>(null);
  const listener = status.listener!;
  const act = async (action: () => Promise<ClusterStatus>, text: string) => {
    try {
      onDone(await action(), text);
    } catch (failure) {
      onFailed(failure);
    }
  };
  const tile = (node: ClusterNode) => (
    <NodeTile
      key={node.id}
      node={node}
      actions={
        isAdmin ? (
          <>
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setRenaming(node)} aria-label={`${node.role === "master" && !node.self ? "Edit" : "Rename"} ${node.name}`}>
              {node.role === "master" && !node.self ? "Edit" : "Rename"}
            </button>
            {node.role === "slave" ? (
              <button type="button" className="btn btn-small btn-ghost" onClick={() => setReplacing(node)} disabled={!user?.mfaEnabled} aria-label={`Replace ${node.name}`}>
                Replace
              </button>
            ) : null}
            {node.self ? null : (
              <ConfirmButton
                label="Remove"
                question={removeQuestion(node)}
                onConfirm={() => act(() => del<ClusterStatus>(`/cluster/nodes/${node.id}`), `Removed ${node.name}.`)}
              />
            )}
          </>
        ) : null
      }
    />
  );

  return (
    <>
      {listener.open ? null : <Banner>{`The cluster port is closed: ${listener.error || "it is opening."} The slaves cannot reach this master. It tries again every few seconds.`}</Banner>}
      {listener.localOnly ? (
        <Banner kind="warn">
          The address for the other nodes is <span className="mono">{listener.address}</span>, which only this machine can reach. Change it under <strong>Edit</strong> before you add
          a node on another machine.
        </Banner>
      ) : null}
      <section className="card" aria-labelledby="cluster-name">
        <div className="card-head">
          <div>
            <h2 id="cluster-name">{status.cluster?.name}</h2>
            <p className="muted small cluster-sub">
              {onlineText(status.nodes)} · other nodes connect to <span className="mono">{listener.address}</span>
            </p>
          </div>
          {isAdmin ? (
            <div className="toolbar">
              <button type="button" className="btn" onClick={() => setEditing(true)}>
                Edit
              </button>
              <button type="button" className="btn btn-primary" onClick={() => setAdding("slave")} disabled={!user?.mfaEnabled}>
                Add a node
              </button>
            </div>
          ) : null}
        </div>
        {isAdmin && !user?.mfaEnabled ? <Banner kind="info">Turn on two-factor sign-in on your Profile to add a node.</Banner> : null}
        <ClusterFabric status={status} />
      </section>
      <section className="card" aria-labelledby="cluster-nodes">
        <h2 id="cluster-nodes">Nodes</h2>
        <p className="muted small cluster-sub">Choose a name to see everything about a node: its addresses, what it runs on, its latest problems, and its history.</p>
        <NodeList nodes={status.nodes} tile={tile} empty="No slave yet. Choose Add a node, then paste the token on another NerdPoll's Cluster page." />
      </section>
      <HaCard status={status} canAdd={isAdmin && user?.mfaEnabled === true} isAdmin={isAdmin} onAdd={() => setAdding("master")} act={act} />
      <AgentsCard isAdmin={isAdmin} mfa={user?.mfaEnabled === true} master={listener.address} />
      {status.joinTokens.length ? (
        <section className="card" aria-labelledby="join-tokens">
          <h2 id="join-tokens">Join tokens not used yet</h2>
          <ul className="cluster-tokens">
            {status.joinTokens.map((token) => (
              <li key={token.id}>
                <span>
                  {token.replaces ? `To replace ${token.replaces}` : token.role === "master" ? "For the HA master" : "For one slave"}, made by {token.createdBy}. Expires <When at={token.expiresAt} />.
                </span>
                <ConfirmButton
                  label="Withdraw"
                  question="Withdraw this join token? A node that has not joined with it yet can no longer do so."
                  onConfirm={() => act(() => del<ClusterStatus>(`/cluster/tokens/${token.id}`), "Withdrew the join token.")}
                />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {isAdmin ? (
        <section className="card" aria-labelledby="end-cluster">
          <div className="spread">
            <div>
              <h2 id="end-cluster">Leave the cluster</h2>
              <p className="muted small cluster-sub">
                {status.nodes.length > 1
                  ? "Remove the other nodes first. This NerdPoll then works on its own again, with everything it has."
                  : "Ends the cluster. This NerdPoll works on its own again, with everything it has, and its cluster port closes."}
              </p>
            </div>
            <ConfirmButton
              label="Leave the cluster"
              className="btn btn-danger"
              disabled={status.nodes.length > 1}
              question={`End the cluster ${status.cluster?.name}? This NerdPoll keeps its networks, devices, and settings, and works on its own.`}
              onConfirm={() => act(() => post<ClusterStatus>("/cluster/leave"), "The cluster ended. This NerdPoll works on its own again.")}
            />
          </div>
        </section>
      ) : null}
      {adding ? <AddNodeDialog kind={adding} hasHa={status.ha !== null} port={status.defaults.port} version={status.nodes.find((node) => node.self)?.version ?? "latest"} onClose={() => setAdding(null)} /> : null}
      {replacing ? <AddNodeDialog kind="slave" replaces={replacing} hasHa={false} port={status.defaults.port} version={status.nodes.find((node) => node.self)?.version ?? "latest"} onClose={() => setReplacing(null)} /> : null}
      {editing ? <EditDialog status={status} onClose={() => setEditing(false)} onDone={onDone} /> : null}
      {renaming ? <RenameDialog node={renaming} onClose={() => setRenaming(null)} onDone={onDone} /> : null}
    </>
  );
}

function NodeTile({ node, actions }: { node: ClusterNode; actions: ReactNode }) {
  const state = NODE_STATE[node.state];
  return (
    <li className={`cluster-node cluster-node-${node.state} cluster-node-${node.role}${node.role === "master" && !node.active ? " cluster-node-ha" : ""}`}>
      <div className="cluster-node-head">
        <span className="cluster-glyph" aria-hidden="true">
          <NodeGlyph role={node.agent ? "agent" : node.role} />
        </span>
        <div className="cluster-node-name">
          <Link to={`/cluster/nodes/${node.id}`}>
            <strong>{node.name}</strong>
          </Link>
          <span className="muted small">
            {roleText(node)}
            {node.self ? " · this node" : ""}
          </span>
        </div>
        <span className={`pill ${state.pill}`} title={state.title}>
          <span className="dot" aria-hidden="true" />
          {state.label}
        </span>
      </div>
      <dl>
        <div>
          <dt>{node.role === "master" ? "Address" : "Connects from"}</dt>
          <dd className="mono">{(node.role === "master" ? node.address : node.ip) || <Dash />}</dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd className="mono">{node.version || <Dash />}</dd>
        </div>
        {node.self ? null : (
          <div>
            <dt>Last heard</dt>
            <dd>
              <When at={node.lastSeenAt} />
            </dd>
          </div>
        )}
        {node.role === "master" && !node.active ? null : (
        <div>
          <dt>Polls</dt>
          <dd title={node.networks.map((network) => network.name).join(", ")}>
            {node.networks.length === 0
              ? "No network"
              : node.networks.length > 2
                ? `${node.networks.length} networks`
                : node.networks.map((network) => network.name).join(", ")}
          </dd>
        </div>
        )}
        <div>
          <dt>Now</dt>
          <dd>{nowText(node)}</dd>
        </div>
      </dl>
      {node.clockSkewSeconds !== null ? <p className="cluster-node-note">{skewText(node.clockSkewSeconds)}. Set the time on that machine, for example with NTP.</p> : null}
      {node.state === "version" ? <p className="cluster-node-note">Run the same version on every node. {node.role === "master" ? "This one copies nothing until then." : `This one gets no work until then.${node.agent ? " Update it under Polling agents." : ""}`}</p> : null}
      {node.misses.length ? (
        <p className="cluster-node-note">It does not reach {node.misses.join(", ")}. It could not work for it after a takeover: open the cluster port between them.</p>
      ) : null}
      {actions ? <div className="cluster-node-actions">{actions}</div> : null}
    </li>
  );
}

const KINDS = [
  { value: "slave", title: "A slave", detail: "It polls networks for the master. It connects to the master, so it needs no open port." },
  { value: "master", title: "The HA master", detail: "It keeps a copy of everything the master holds, and takes over when the master is gone: it then polls the networks the master polls, from where it is. The other nodes must reach it on its cluster port." },
] as const;

/** The commands for an agent NerdPoll does not manage: its own card updates the ones NerdPoll installed. */
function AgentReplacement({ name, token }: { name: string; token: string }) {
  const { data, error } = useLoad(() => get<{ file: AgentFile | null; problem: string }>("/agents"), []);
  const file = data?.file;
  if (!file) return <Banner kind="warn">{error || data?.problem || ""}</Banner>;
  const ways = [
    { key: "switch", title: "On a Cisco Catalyst 9000", commands: replaceOnSwitch(name, token, file.name), before: "Copy the file to the switch's SSD first: usbflash1: on a Catalyst 9300, disk0: on the others. Wait after the install command until show app-hosting list says DEPLOYED." },
    { key: "docker", title: "Or on a Docker host", commands: replaceInDocker(name, token, file.name, file.image), before: "Copy the file to that machine first." },
  ];
  return (
    <>
      <p className="small muted">
        These commands are for an agent installed by hand. For one in the list of <strong>Polling agents</strong>, <strong>Update</strong> there does it for you.
      </p>
      <div className="form-actions">
        <DownloadLink href="/api/agents/package" filename={file.name}>
          Download {file.name}
        </DownloadLink>
      </div>
      {ways.map((way) => (
        <section key={way.key} className="agent-way">
          <h3>{way.title}</h3>
          <p className="small muted">{way.before}</p>
          <pre className="cluster-command" tabIndex={0} aria-label={`Commands ${way.key === "switch" ? "for the switch" : "for Docker"}`}>
            {way.commands}
          </pre>
          <div className="form-actions">
            <CopyButton text={way.commands}>Copy the commands</CopyButton>
          </div>
        </section>
      ))}
    </>
  );
}

function AddNodeDialog({ kind: first, replaces, hasHa, port, version, onClose }: { kind: "slave" | "master"; replaces?: ClusterNode; hasHa: boolean; port: number; version: string; onClose: () => void }) {
  const [kind, setKind] = useState(first);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [made, setMade] = useState<{ token: string; expiresAt: string } | null>(null);
  const { busy, submit } = useBusy();
  const save = submit(async () => {
    setError("");
    try {
      setMade(await post<{ token: string; expiresAt: string }>("/cluster/tokens", { code, role: kind, ...(replaces ? { replaces: replaces.id } : {}) }));
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
    }
  });
  const title = replaces ? `Replace ${replaces.name}` : "Add a node";
  if (made) {
    const command = kind === "master" ? dockerMaster(made.token, version, address) : dockerSlave(made.token, version);
    return (
      <Modal title={replaces ? title : kind === "master" ? "Add the HA master" : title} onClose={onClose} wide>
        <Banner kind="ok">The join token is ready. Copy it now: it is not shown again. It works once, for an hour.</Banner>
        <code className="token-secret cluster-token" aria-label="The new join token">
          {made.token}
        </code>
        <div className="form-actions">
          <CopyButton primary text={made.token}>
            Copy the token
          </CopyButton>
        </div>
        {replaces ? (
          <p className="small muted">
            The machine that joins with it becomes {replaces.name}, whatever name it gives itself. Until then, the old one goes on working; then it is shut out.
          </p>
        ) : null}
        {replaces?.agent ? (
          <AgentReplacement name={replaces.name} token={made.token} />
        ) : (
          <>
            <h3>On a NerdPoll that is already running</h3>
            <p className="small muted">
              Sign in to it, open <strong>Cluster</strong>, and paste the token under <strong>Join a cluster</strong>. It must run the same version as this one.
            </p>
            <h3>Or start a new one in Docker</h3>
            <p className="small muted">Run this on the other machine. It joins by itself on its first start; nobody has to sign in to it.</p>
            {kind === "master" ? (
              <Field label="Address of that machine" hint="A name or an IP address the other nodes can reach. It goes into the command.">
                <input value={address} onChange={(event) => setAddress(event.target.value)} maxLength={300} placeholder={`poller2.example.com:${port}`} spellCheck={false} />
              </Field>
            ) : null}
            <pre className="cluster-command" tabIndex={0} aria-label={`Docker command for ${kind === "master" ? "the HA master" : "a slave"}`}>
              {command}
            </pre>
          </>
        )}
        <div className="form-actions">
          {replaces?.agent ? null : (
            <CopyButton text={command}>Copy the command</CopyButton>
          )}
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={title} onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={save} className="stack">
        {replaces ? (
          <p className="cluster-fine">
            Another machine takes the place of {replaces.name}: it gets the same name and polls the same networks. The old one is shut out the moment the new one joins.
            {replaces.agent ? " To update an agent you installed by hand, replace it with the new version on the same device." : " Its password and users are the new machine's own."}
          </p>
        ) : (
        <fieldset className="scope-choice">
          <legend>What it becomes</legend>
          {KINDS.map((option) => (
            <label key={option.value} className={`scope-option${kind === option.value ? " selected" : ""}`}>
              <input type="radio" name="node-kind" value={option.value} checked={kind === option.value} disabled={option.value === "master" && hasHa} onChange={() => setKind(option.value)} />
              <span>
                <strong>{option.title}</strong>
                <span className="muted small">{option.value === "master" && hasHa ? "This cluster has one already." : option.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
        )}
        <p className="muted small cluster-fine">
          {kind === "master"
            ? "The join token lets one machine into the cluster. The HA master is given the whole database and the key to its credentials, so choose a machine you trust as much as this one."
            : "The join token lets one machine into the cluster. A slave is given the credentials of the networks it polls, so choose a machine you trust with them."}
        </p>
        <Field label="Code from your authenticator app" hint="A recovery code does not work here.">
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\s*\d{3}\s?\d{3}\s*"
            maxLength={8}
          />
        </Field>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Making the token…" : "Make a join token"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EditDialog({ status, onClose, onDone }: { status: ClusterStatus; onClose: () => void; onDone: Done }) {
  const [clusterName, setClusterName] = useState(status.cluster?.name ?? "");
  const [address, setAddress] = useState(status.listener?.address ?? "");
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const save = submit(async () => {
    setError("");
    try {
      onDone(await put<ClusterStatus>("/cluster", { clusterName, address }), "Saved the cluster.");
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <Modal title="Edit the cluster" onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={save} className="stack">
        <Field label="Cluster name">
          <input value={clusterName} onChange={(event) => setClusterName(event.target.value)} required maxLength={60} />
        </Field>
        <Field
          label="Address for the other nodes"
          hint={`Slaves that are connected learn a new address by themselves. Keep the old one working until each has been online once; ${status.ha ? "one that missed it asks the HA master." : "one that missed it must join again."}`}
        >
          <input value={address} onChange={(event) => setAddress(event.target.value)} required maxLength={300} spellCheck={false} />
        </Field>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

function RenameDialog({ node, onClose, onDone }: { node: ClusterNode; onClose: () => void; onDone: Done }) {
  const [name, setName] = useState(node.name);
  const other = node.role === "master" && !node.self;
  const [address, setAddress] = useState(node.address);
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const save = submit(async () => {
    setError("");
    try {
      onDone(await patch<ClusterStatus>(`/cluster/nodes/${node.id}`, { name, ...(other ? { address } : {}) }), other ? `Saved ${name}.` : `Renamed ${node.name} to ${name}.`);
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <Modal title={`${other ? "Edit" : "Rename"} ${node.name}`} onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={save} className="stack">
        <Field label="Name">
          <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} />
        </Field>
        {other ? (
          <Field label="Address for the other nodes" hint="A name or an IP address every other node can reach, with a port if it is not 8791.">
            <input value={address} onChange={(event) => setAddress(event.target.value)} required maxLength={300} spellCheck={false} />
          </Field>
        ) : null}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {other ? "Save" : "Rename"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
