import { useEffect, useState, type ReactNode } from "react";
import { Banner, ConfirmButton, Empty, Field, Modal, PageHead, Pager, useBusy, When } from "../components/ui";
import { del, errorText, get, patch, post, put } from "../lib/api";
import { NODE_STATE, dockerSlave, jobsText, onlineText, removeQuestion, skewText } from "../lib/cluster";
import { usePaged } from "../lib/paging";
import { useSession } from "../lib/session";
import type { ClusterNode, ClusterStatus } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Message = { kind: "ok" | "error" | "warn"; text: string } | null;

/** Distributed nodes (#162): what this NerdPoll is among the others, and on the master, every node. */
export function ClusterPage() {
  const { isAdmin, nodeRole, refresh } = useSession();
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
        lead="Several NerdPolls working as one, for networks too large or too spread out for a single poller. The master holds the inventory; slaves do its polling and send it what they read."
      />
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!data ? (
        error ? null : <Empty>Loading the cluster…</Empty>
      ) : data.role === "standalone" ? (
        <Standalone status={data} isAdmin={isAdmin} onDone={done} onStart={() => setMessage(null)} />
      ) : data.role === "slave" ? (
        <Slave status={data} isAdmin={isAdmin} onDone={done} onFailed={failed} />
      ) : (
        <Master status={data} isAdmin={isAdmin} onDone={done} onFailed={failed} />
      )}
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
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const save = submit(async () => {
    setError("");
    onStart();
    try {
      const next = await post<ClusterStatus>("/cluster/join", { token, nodeName });
      onDone(next, `Joined ${next.cluster?.name ?? "the cluster"} as ${next.node?.name ?? nodeName}.`);
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <section className="card" aria-labelledby="join-cluster">
      <h2 id="join-cluster">Join a cluster</h2>
      <p className="muted small">
        This node becomes a slave. On the master, open <strong>Cluster</strong>, choose <strong>Add a node</strong>, and paste the token here.
      </p>
      <Banner>{error}</Banner>
      <form onSubmit={save} className="stack">
        <Field label="Join token" hint="It starts with npj_ and works once.">
          <textarea value={token} onChange={(event) => setToken(event.target.value)} required maxLength={4000} rows={3} spellCheck={false} autoComplete="off" />
        </Field>
        <Field label="This node's name">
          <input value={nodeName} onChange={(event) => setNodeName(event.target.value)} required maxLength={60} />
        </Field>
        <p className="muted small cluster-fine">
          Networks and devices already on this node stay in its database, but it stops scanning them and sends nothing out while it is a slave. They come back when it leaves the
          cluster.
        </p>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Joining…" : "Join as a slave"}
          </button>
        </div>
      </form>
    </section>
  );
}

// --- slave ----------------------------------------------------------------------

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
            {master.removed ? (
              <span className="pill pill-bad">Removed</span>
            ) : master.reachable ? (
              <span className="pill pill-ok">Connected</span>
            ) : (
              <span className="pill pill-bad">Not connected</span>
            )}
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
      {isAdmin ? (
        <div className="form-actions">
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

// --- master ---------------------------------------------------------------------

function Master({ status, isAdmin, onDone, onFailed }: { status: ClusterStatus; isAdmin: boolean; onDone: Done; onFailed: (failure: unknown) => void }) {
  const { user } = useSession();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState<ClusterNode | null>(null);
  const listener = status.listener!;
  const masters = status.nodes.filter((node) => node.role === "master");
  const slaves = status.nodes.filter((node) => node.role === "slave");
  const paged = usePaged(slaves, "");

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
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setRenaming(node)} aria-label={`Rename ${node.name}`}>
              Rename
            </button>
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
              <button type="button" className="btn btn-primary" onClick={() => setAdding(true)} disabled={!user?.mfaEnabled}>
                Add a node
              </button>
            </div>
          ) : null}
        </div>
        {isAdmin && !user?.mfaEnabled ? <Banner kind="info">Turn on two-factor sign-in on your Profile to add a node.</Banner> : null}
        <div className="cluster-tree">
          <ul className="cluster-tier" aria-label="Masters">
            {masters.map(tile)}
          </ul>
          <span className="cluster-trunk" aria-hidden="true" />
          {slaves.length ? (
            <ul className="cluster-tier cluster-slaves" aria-label="Slaves">
              {paged.shown.map(tile)}
            </ul>
          ) : (
            <Empty>No slave yet. Choose Add a node, then paste the token on another NerdPoll's Cluster page.</Empty>
          )}
        </div>
        <Pager state={paged.state} total={paged.total} label="Slave pages" />
      </section>
      {status.joinTokens.length ? (
        <section className="card" aria-labelledby="join-tokens">
          <h2 id="join-tokens">Join tokens not used yet</h2>
          <ul className="cluster-tokens">
            {status.joinTokens.map((token) => (
              <li key={token.id}>
                <span>
                  For one slave, made by {token.createdBy}. Expires <When at={token.expiresAt} />.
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
      {adding ? <AddNodeDialog version={status.nodes.find((node) => node.self)?.version ?? "latest"} onClose={() => setAdding(false)} /> : null}
      {editing ? <EditDialog status={status} onClose={() => setEditing(false)} onDone={onDone} /> : null}
      {renaming ? <RenameDialog node={renaming} onClose={() => setRenaming(null)} onDone={onDone} /> : null}
    </>
  );
}

function NodeTile({ node, actions }: { node: ClusterNode; actions: ReactNode }) {
  const state = NODE_STATE[node.state];
  return (
    <li className={`cluster-node cluster-node-${node.state} cluster-node-${node.role}`}>
      <div className="cluster-node-head">
        <span className="cluster-glyph" aria-hidden="true">
          <NodeGlyph role={node.role} />
        </span>
        <div className="cluster-node-name">
          <strong>{node.name}</strong>
          <span className="muted small">
            {node.role === "master" ? "Master" : "Slave"}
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
          <dd className="mono">{(node.role === "master" ? node.address : node.ip) || "—"}</dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd className="mono">{node.version || "—"}</dd>
        </div>
        {node.self ? null : (
          <div>
            <dt>Last heard</dt>
            <dd>
              <When at={node.lastSeenAt} />
            </dd>
          </div>
        )}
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
        <div>
          <dt>Now</dt>
          <dd>{jobsText(node.jobs)}</dd>
        </div>
      </dl>
      {node.clockSkewSeconds !== null ? <p className="cluster-node-note">{skewText(node.clockSkewSeconds)}. Set the time on that machine, for example with NTP.</p> : null}
      {node.state === "version" ? <p className="cluster-node-note">Run the same version on every node. This one gets no work until then.</p> : null}
      {actions ? <div className="cluster-node-actions">{actions}</div> : null}
    </li>
  );
}

/** One node, drawn: a master as a stack that holds the data, a slave as a radar dish that polls. */
function NodeGlyph({ role }: { role: "standalone" | "master" | "slave" }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {role === "slave" ? (
        <>
          <circle cx="12" cy="12" r="2.2" />
          <path d="M7.5 16.5a6.4 6.4 0 0 1 0-9M16.5 7.5a6.4 6.4 0 0 1 0 9M4.6 19.4a10.5 10.5 0 0 1 0-14.8M19.4 4.6a10.5 10.5 0 0 1 0 14.8" />
        </>
      ) : (
        <>
          <ellipse cx="12" cy="5.5" rx="7.5" ry="2.8" />
          <path d="M4.5 5.5v6.5c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V5.5M4.5 12v6.3c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8V12" />
        </>
      )}
    </svg>
  );
}

function AddNodeDialog({ version, onClose }: { version: string; onClose: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [made, setMade] = useState<{ token: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState("");
  const { busy, submit } = useBusy();
  const save = submit(async () => {
    setError("");
    try {
      setMade(await post<{ token: string; expiresAt: string }>("/cluster/tokens", { code }));
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
    }
  });
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setError("Copy did not work here. Select the text and copy it by hand.");
    }
  };
  if (made) {
    return (
      <Modal title="Add a node" onClose={onClose} wide>
        <Banner kind="ok">The join token is ready. Copy it now: it is not shown again. It works once, for an hour.</Banner>
        <Banner>{error}</Banner>
        <code className="token-secret cluster-token" aria-label="The new join token">
          {made.token}
        </code>
        <div className="form-actions">
          <button type="button" className="btn btn-primary" onClick={() => void copy("token", made.token)}>
            {copied === "token" ? "Copied" : "Copy the token"}
          </button>
        </div>
        <h3>On a NerdPoll that is already running</h3>
        <p className="small muted">
          Sign in to it, open <strong>Cluster</strong>, and paste the token under <strong>Join a cluster</strong>. It must run the same version as this one.
        </p>
        <h3>Or start a new one in Docker</h3>
        <p className="small muted">Run this on the other machine. It joins by itself on its first start; nobody has to sign in to it.</p>
        <pre className="cluster-command" tabIndex={0} aria-label="Docker command for a slave">
          {dockerSlave(made.token, version)}
        </pre>
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => void copy("command", dockerSlave(made.token, version))}>
            {copied === "command" ? "Copied" : "Copy the command"}
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title="Add a node" onClose={onClose}>
      <p className="muted small">
        A join token lets one machine into the cluster as a slave. A slave is given the credentials of the networks it polls, so give the token only to a machine you trust with
        them.
      </p>
      <Banner>{error}</Banner>
      <form onSubmit={save} className="stack">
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
          hint="Slaves that are connected learn a new address by themselves. Keep the old one working until each has been online once; one that missed it must join again."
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
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const save = submit(async () => {
    setError("");
    try {
      onDone(await patch<ClusterStatus>(`/cluster/nodes/${node.id}`, { name }), `Renamed ${node.name} to ${name}.`);
      onClose();
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <Modal title={`Rename ${node.name}`} onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={save} className="stack">
        <Field label="Name">
          <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={60} />
        </Field>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Rename
          </button>
        </div>
      </form>
    </Modal>
  );
}
