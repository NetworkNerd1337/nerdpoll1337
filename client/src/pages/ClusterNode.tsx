import type { ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { FabricSwatch } from "../components/FabricMarks";
import { Banner, Dash, Empty, PageHead, Pager, When } from "../components/ui";
import { get } from "../lib/api";
import { eventText, NODE_STATE, nowText, roleText, skewText } from "../lib/cluster";
import { fabricOf, linkLook, nameOf, type FabricKind } from "../lib/fabric";
import { dateTime, duration } from "../lib/format";
import { usePaged } from "../lib/paging";
import { useSession } from "../lib/session";
import type { ClusterNode, ClusterNodeDetails, ClusterStatus } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Loaded = { status: ClusterStatus; details: ClusterNodeDetails };

/** One node of the cluster, with everything known about it (#314). */
export function ClusterNodePage() {
  const { id = "" } = useParams();
  const { data, error } = useLoad<Loaded>(async () => {
    const [status, details] = await Promise.all([get<ClusterStatus>("/cluster"), get<ClusterNodeDetails>(`/cluster/nodes/${encodeURIComponent(id)}`)]);
    return { status, details };
  }, [id], 5000);
  // The page keeps what it has while the next node loads.
  const loaded = data?.details.node.id === id ? data : null;
  const node = loaded?.details.node;
  return (
    <>
      <nav className="cluster-back" aria-label="Back">
        <Link to="/cluster">← Cluster</Link>
      </nav>
      <PageHead title={node?.name ?? "Node"} docs="clusterNode" lead={node ? [roleText(node), node.self ? "this node" : "", loaded.status.cluster?.name].filter(Boolean).join(" · ") : undefined}>
        {node ? (
          <span className={`pill ${NODE_STATE[node.state].pill}`} title={NODE_STATE[node.state].title}>
            <span className="dot" aria-hidden="true" />
            {NODE_STATE[node.state].label}
          </span>
        ) : null}
      </PageHead>
      <Banner>{error}</Banner>
      {loaded ? <Details {...loaded} /> : error ? null : <Empty>Loading the node…</Empty>}
    </>
  );
}

const kindOf = (node: ClusterNode): FabricKind => (node.role === "master" ? (node.active ? "master" : "standby") : node.agent ? "agent" : "slave");

function runsOn({ facts, installedOn, node }: ClusterNodeDetails): string {
  if (installedOn) return `A switch: ${installedOn.device || installedOn.address}`;
  if (node.agent) return "A switch or a Docker host, as an agent";
  if (!facts) return "Not known";
  return facts.container ? "A container" : "A machine, without a container";
}

function Details({ status, details }: Loaded) {
  const { node, facts, runningSince, reads, links, problems, history } = details;
  const fabric = fabricOf(status);
  const { user } = useSession();
  const paged = usePaged(history, node.id);
  const connections = usePaged(links, node.id);
  const up = runningSince && node.state !== "offline" ? duration(Math.max(0, (Date.now() - Date.parse(runningSince)) / 1000)) : "";
  return (
    <>
      {node.clockSkewSeconds !== null ? <Banner kind="warn">{skewText(node.clockSkewSeconds)}. Set the time on that machine, for example with NTP.</Banner> : null}
      {node.misses.length ? <Banner kind="warn">It does not reach {node.misses.join(", ")}. It could not work for it after a takeover: open the cluster port between them.</Banner> : null}
      <section className="card node-top" aria-labelledby="node-now">
        <FabricSwatch kind={kindOf(node)} large />
        <div className="node-top-text">
          <h2 id="node-now">Now</h2>
          <dl className="node-figures">
            <Fact label="Doing">{node.state === "offline" ? "Does not answer" : nowText(node)}</Fact>
            <Fact label="Running for">{up || <Dash />}</Fact>
            <Fact label="Reads done">{reads ? <span title={`Since ${dateTime(reads.since)}`}>{reads.done.toLocaleString()}</span> : <Dash />}</Fact>
            <Fact label="Last heard">{node.self ? "This node" : <When at={node.lastSeenAt} />}</Fact>
          </dl>
        </div>
      </section>
      <div className="node-grid">
        <section className="card" aria-labelledby="node-runs-on">
          <h2 id="node-runs-on">What it runs on</h2>
          <dl className="node-facts">
            <Fact label="Kind">{runsOn(details)}</Fact>
            {details.installedOn ? (
              <Fact label="Address of the switch">
                <span className="mono">{details.installedOn.address}</span>
              </Fact>
            ) : null}
            {facts ? (
              <>
                <Fact label={facts.container ? "Container's name" : "Host name"}>
                  <span className="mono">{facts.host || <Dash />}</span>
                </Fact>
                <Fact label="System">{facts.os || <Dash />}</Fact>
                <Fact label="Kernel">
                  <span className="mono">{facts.kernel || <Dash />}</span>
                </Fact>
                <Fact label="Processor">
                  {facts.cpus} core{facts.cpus === 1 ? "" : "s"}, {facts.arch}
                </Fact>
                <Fact label="Memory">{`${(facts.memory / 2 ** 30).toFixed(1)} GB`}</Fact>
              </>
            ) : null}
            <Fact label="NerdPoll">
              <span className="mono">{node.version || <Dash />}</span>
            </Fact>
            {facts ? (
              <Fact label="Node.js">
                <span className="mono">{facts.node}</span>
              </Fact>
            ) : null}
            <Fact label="Started">{runningSince ? <When at={runningSince} exact /> : <Dash />}</Fact>
          </dl>
          {facts ? null : <p className="muted small node-later">It tells more the first time it is online with this version.</p>}
        </section>
        <section className="card" aria-labelledby="node-addresses">
          <h2 id="node-addresses">Addresses</h2>
          <dl className="node-facts">
            {node.role === "master" ? (
              <Fact label="For the other nodes">
                <span className="mono">{node.address || <Dash />}</span>
              </Fact>
            ) : (
              <Fact label="Connects from">
                <span className="mono">{node.ip || <Dash />}</span>
              </Fact>
            )}
            {facts?.addresses.map((each) => (
              <Fact key={`${each.name} ${each.address}`} label={each.name}>
                <span className="mono">{each.address}</span>
              </Fact>
            ))}
          </dl>
          {facts && facts.addresses.length === 0 ? <p className="muted small node-later">It has no address but its own loopback.</p> : null}
          {facts?.container ? <p className="muted small node-later">These are the container&apos;s own addresses. The other nodes may see the address of its host.</p> : null}
        </section>
        <section className="card" aria-labelledby="node-connections">
          <h2 id="node-connections">Connections</h2>
          {links.length ? (
            <ul className="node-links">
              {connections.shown.map((link) => {
                const other = link.from === node.id ? link.to : link.from;
                const look = linkLook(link, fabric, status.ha);
                return (
                  <li key={`${link.from} ${link.to} ${link.kind}`}>
                    <div>
                      <Link to={`/cluster/nodes/${other}`}>{nameOf(fabric, other)}</Link>
                      <span className={`pill ${look.pill}`}>{look.label}</span>
                      {link.ms === null ? null : <span className="muted small">{link.ms.toLocaleString()} ms</span>}
                    </div>
                    <span className="muted small">{look.text}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty>No connection to another node yet.</Empty>
          )}
          <Pager state={connections.state} total={connections.total} label="Connection pages" />
        </section>
        {node.role === "master" && !node.active ? null : (
          <section className="card" aria-labelledby="node-networks">
            <h2 id="node-networks">Networks it polls</h2>
            {node.networks.length ? (
              <ul className="node-networks">
                {node.networks.map((network) => (
                  <li key={network.id}>
                    <Link to={`/devices?networkId=${network.id}`}>{network.name}</Link>
                    {network.only ? <span className="muted small">only this node</span> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <Empty>It polls no network. Choose its networks on their forms.</Empty>
            )}
          </section>
        )}
      </div>
      {problems ? (
        <section className="card" aria-labelledby="node-problems">
          <h2 id="node-problems">Latest warnings and errors</h2>
          <p className="muted small cluster-sub">From its own log since it started, newest first. The log itself has everything.</p>
          {problems.length ? (
            <ul className="node-problems">
              {problems.map((problem, at) => (
                <li key={`${problem.at} ${at}`} className={`node-problem-${problem.level}`}>
                  <span className={`pill ${problem.level === "error" ? "pill-bad" : "pill-warn"}`}>{problem.level === "error" ? "Error" : "Warning"}</span>
                  <span>{problem.text}</span>
                  <span className="muted small">
                    <When at={problem.at} />
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>{node.state === "offline" ? "None known. It cannot say while it is offline." : "None since it started."}</Empty>
          )}
        </section>
      ) : user?.role === "admin" ? null : (
        <p className="muted small">Its warnings and errors are for administrators.</p>
      )}
      <section className="card" aria-labelledby="node-history">
        <h2 id="node-history">History in the cluster</h2>
        {history.length ? (
          <>
            <ol className="node-history">
              {paged.shown.map((event, at) => {
                const { label, tone } = eventText(event);
                return (
                  <li key={`${event.at} ${event.kind} ${at}`} className={`node-event-${tone}`}>
                    <span className="node-event-what">
                      <strong>{label}</strong>
                      {event.detail ? <span className="small muted">{event.detail}</span> : null}
                    </span>
                    <span className="muted small">
                      <When at={event.at} exact />
                    </span>
                  </li>
                );
              })}
            </ol>
            <Pager state={paged.state} total={paged.total} label="History pages" />
          </>
        ) : (
          <Empty>Nothing yet. NerdPoll writes down when a node joins, starts, stops answering, and changes its role or version.</Empty>
        )}
      </section>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
