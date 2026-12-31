import { CloudTunnelsView } from "../components/CloudTunnels";
import { Fragment, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { PortCabling } from "../components/Cabling";
import { DevicePlanFindings } from "../components/IpPlans";
import { NerdGramFactsCard } from "../components/NerdGramFacts";
import { ConfigCard } from "../components/ConfigCard";
import { HardwareCard } from "../components/HardwareCard";
import { AccessPointsCard } from "../components/AccessPointsCard";
import { VirtualMachineOn, VirtualMachinesCard } from "../components/VirtualMachinesCard";
import { IpsecTunnelsCard } from "../components/DeviceTunnels";
import { RedundancyCard } from "../components/RedundancyCard";
import { SpanningTreeCard } from "../components/SpanningTreeCard";
import { ChangeTable } from "../components/ChangeTable";
import { CertificateCell, EndpointDetail, HostKeysCell, NegotiatedCell, VersionChips } from "../components/CryptoBits";
import { credentialAt } from "../components/CredentialLink";
import { GuideLink } from "../components/DocsButton";
import { IdentifiedAs } from "../components/AiBits";
import { Banner, ExportLink, ConfirmButton, Empty, Field, MissingPage, Modal, PageHead, Pager, StatusPill, When, useBusy, Dash } from "../components/ui";
import { del, errorText, get, patch, post, query } from "../lib/api";
import { CONTROLLERS, isController } from "../lib/controllers";
import { pillClass, place } from "../lib/crypto";
import { carriesVlan, dateTime, duration, isLinkLocal, peerProtocol, relativeTime, speed, switchportText } from "../lib/format";
import { useSession } from "../lib/session";
import { usePaged } from "../lib/paging";
import type { CableCheck, CableFinding, PlanCheck, ChangeList, CloudDetails, CryptoEndpoint, KnownCrypto, Device, DeviceInterface, DeviceLink, DeviceNeighbor, DeviceRedundancy, DeviceTunnel, DeviceSpanningTree, Endpoint, RoutingPeer, Vlan } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Detail = {
  device: Device;
  cloud: CloudDetails | null;
  interfaces: DeviceInterface[];
  vlans: Vlan[];
  neighbors: DeviceNeighbor[];
  routingPeers: RoutingPeer[];
  redundancy: DeviceRedundancy[];
  ipsecTunnels: DeviceTunnel[];
  spanningTree: DeviceSpanningTree | null;
  links: DeviceLink[];
  /** How many NerdGram connections draw the device's network (#131). */
  nerdgramConnections: number;
  componentCount: number;
  accessPointCount: number;
  accessPointsDown: number;
  virtualMachineCount: number;
  virtualMachinesDown: number;
  /** Configuration backups (#134): how many the device keeps, and whether its network takes them. */
  configCount: number;
  configBackups: boolean;
  /** The credentials it last answered to, for an administrator (#264). */
  credentials: { id: number; name: string; kind: string }[];
};

const LINK_KIND: Record<DeviceLink["kind"], string> = { cloud: "Cloud", cdp: "CDP", lldp: "LLDP", ipsec: "IPsec", ospf: "OSPF", bgp: "BGP", eigrp: "EIGRP", isis: "IS-IS", mac: "MAC address", subnet: "Shared subnet" };

const READ_BY: Record<Device["polledVia"], string> = { snmp: "SNMP", ssh: "SSH only (no SNMP answer)", gnmi: "gNMI (OpenConfig)", aws: "AWS", azure: "Azure", gcp: "GCP", unifi: CONTROLLERS.unifi.readBy, meraki: CONTROLLERS.meraki.readBy, mist: CONTROLLERS.mist.readBy, aruba_central: CONTROLLERS.aruba_central.readBy, catalyst_center: CONTROLLERS.catalyst_center.readBy, vcenter: CONTROLLERS.vcenter.readBy, proxmox: CONTROLLERS.proxmox.readBy };

/** An interface the Active only switch keeps: up, or with an address. */
const isActive = (item: DeviceInterface) => item.operStatus === "up" || item.ipv4.length > 0 || item.ipv6.length > 0;

export function DeviceDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { isAdmin } = useSession();
  const { data, error, reload } = useLoad(() => get<Detail>(`/devices/${id}`), [id]);
  // Cabling (#129): the device's ports whose neighbor differs from a NerdGram cable map. A failure only hides the column.
  const cabling = useLoad(() => get<{ items: CableCheck[] }>(`/nerdgram/cabling?deviceId=${id}`), [id]);
  // IP and VLAN plans (#130): how this device's addresses and VLANs compare with NerdGram's plans. A failure only hides them.
  const plans = useLoad(() => get<{ items: PlanCheck[] }>(`/nerdgram/ipplans?deviceId=${id}`), [id]);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [onlyActive, setOnlyActive] = useState(false);
  // Each table pages on its own; hooks come before the loading returns.
  const neighborPages = usePaged(data?.neighbors);
  const peerPages = usePaged(data?.routingPeers);
  const linkPages = usePaged(data?.links);
  const vlanPages = usePaged(data?.vlans);
  const interfacePages = usePaged(data ? (onlyActive ? data.interfaces.filter(isActive) : data.interfaces) : undefined, undefined, [onlyActive]);

  if (error && !data)
    return (
      <MissingPage title="Device" docs="device" error={error}>
        It may have been deleted, or removed after it stopped answering. <Link to="/devices">See all devices</Link>
      </MissingPage>
    );
  if (!data) return <Empty>Loading device…</Empty>;
  const { device, cloud, interfaces, vlans, neighbors, routingPeers, links } = data;
  const isCloud = cloud !== null;
  const credentialOf = (kind: string) => data.credentials.find((item) => item.kind.startsWith(kind));
  const sshCredential = credentialOf("ssh");
  /** A credential's name, which opens its row on Credentials for an administrator. */
  const credentialName = (kind: string, name: string) => {
    const credential = credentialOf(kind);
    return credential ? <Link to={credentialAt(credential.id)}>{credential.name}</Link> : name;
  };
  const hasVrf = interfaces.some((item) => item.vrf);
  const hasPeerVrf = routingPeers.some((item) => item.vrf);
  const hasLocalId = routingPeers.some((item) => item.localId);
  // Port-channels: each bundle's member count, by the bundle's name.
  const bundleSizes = new Map<string, number>();
  for (const item of interfaces) if (item.memberOf) bundleSizes.set(item.memberOf, (bundleSizes.get(item.memberOf) ?? 0) + 1);
  const hasBundles = bundleSizes.size > 0;
  const hasSwitchports = interfaces.some((item) => item.switchport);
  const vlanNames = new Map(vlans.map((item) => [item.id, item.name]));
  const shown = onlyActive ? interfaces.filter(isActive) : interfaces;
  const cableChecks = (cabling.data?.items ?? []).filter((check) => check.checkedAt !== null);
  const hasCabling = cableChecks.length > 0;
  const portFindings = new Map<string, CableFinding[]>();
  for (const check of cableChecks) {
    for (const finding of check.findings) {
      const key = (finding.interface || finding.port).toLowerCase();
      portFindings.set(key, [...(portFindings.get(key) ?? []), finding]);
    }
  }
  const cablingDifferences = cableChecks.reduce((total, check) => total + check.findings.filter((finding) => finding.kind !== "unseen" && finding.kind !== "unnamed").length, 0);
  const cablingUnseen = cableChecks.reduce((total, check) => total + check.findings.filter((finding) => finding.kind === "unseen").length, 0);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setActionError("");
    setMessage("");
    try {
      await action();
      setMessage(done);
      await reload();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };

  return (
    <>
      <PageHead
        title={device.name}
        docs="device"
        lead={
          <>
            {device.managementIp ? (
              <>
                <span className="mono">{device.managementIp}</span> ·{" "}
              </>
            ) : null}
            {device.vendor || "Unknown vendor"}
            {device.platform ? ` · ${device.platform}` : ""}
          </>
        }
      >
        <StatusPill status={device.status} />
        {device.networkId ? (
          <Link className="btn" to={`/map?networkId=${device.networkId}&deviceId=${device.id}`}>
            Show on map
          </Link>
        ) : null}
        {isAdmin ? (
          <>
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              Edit role & site
            </button>
            <ConfirmButton
              label="Delete"
              className="btn btn-danger"
              question={`Delete ${device.name}? It comes back if a later scan finds it again.`}
              onConfirm={async () => {
                // Not through run(): it would reload this page, which no longer exists.
                setActionError("");
                try {
                  await del(`/devices/${device.id}`);
                  navigate("/devices");
                } catch (failure) {
                  setActionError(errorText(failure));
                }
              }}
            />
          </>
        ) : null}
      </PageHead>
      <Banner>{actionError || error}</Banner>
      <Banner kind="ok">{message}</Banner>
      {device.staleSince ? (
        <Banner kind="warn">
          Stale since {dateTime(device.staleSince)}: it last answered {dateTime(device.lastSeenAt)}. A scan that reaches it again clears this.
        </Banner>
      ) : null}

      {device.hostKeyChangedAt ? (
        <Banner kind="error">
          Another SSH host key: since {dateTime(device.hostKeyChangedAt)}, this device presents a different SSH host key than the one stored, and NerdPoll does not sign in to it over SSH. Something else may answer at
          its address. Check that the device was replaced or reinstalled, or that its key was made anew.{" "}
          {isAdmin ? "Only then choose Forget host key below, and the next scan stores the new key." : "An administrator can then choose Forget host key, and the next scan stores the new key."}{" "}
          <GuideLink to="docs/troubleshooting.md#a-changed-ssh-host-key">What to check</GuideLink>
        </Banner>
      ) : null}

      {isCloud ? <CloudCard device={device} cloud={cloud} /> : null}

      <div className="grid-2">
        <section className="card">
          <h2>Identity</h2>
          <dl className="facts">
            <dt>{isCloud ? "Name" : "sysName"}</dt>
            <dd>{device.sysName || <Dash />}</dd>
            <dt>Vendor</dt>
            <dd>{device.vendor || <Dash />}</dd>
            <dt>Platform</dt>
            <dd>{device.platform || <Dash />}</dd>
            {isCloud ? null : (
              <>
                <dt>Version</dt>
                <dd>{device.osVersion || <Dash />}</dd>
              </>
            )}
            <dt>Model</dt>
            <dd>{device.model || device.productName || <Dash />}</dd>
            {isCloud ? null : (
              <>
                <dt>Serial</dt>
                <dd className="mono">{device.serial || <Dash />}</dd>
                <dt>sysObjectID</dt>
                <dd className="mono">
                  {device.sysObjectId || <Dash />}
                  {device.sysObjectName ? <div className="muted">{device.sysObjectName}</div> : null}
                </dd>
              </>
            )}
            <dt>Role</dt>
            <dd>{device.role || <Dash />}</dd>
            <dt>Site</dt>
            <dd>{device.site || <Dash />}</dd>
            {isCloud ? null : (
              <>
                <dt>Location</dt>
                <dd>{device.sysLocation || <Dash />}</dd>
                <dt>Contact</dt>
                <dd>{device.sysContact || <Dash />}</dd>
              </>
            )}
          </dl>
        </section>
        <section className="card">
          <h2>Polling</h2>
          <dl className="facts">
            <dt>Network</dt>
            <dd>{device.networkId && device.networkName ? <Link to={`/devices?networkId=${device.networkId}`}>{device.networkName}</Link> : <Dash />}</dd>
            <dt>Read by</dt>
            <dd>
              {READ_BY[device.polledVia] ?? device.polledVia}
              {device.polledNode ? `, by ${device.polledNode}` : ""}
            </dd>
            {isController(device.polledVia) ? (
              <>
                <dt>{CONTROLLERS[device.polledVia].place}</dt>
                <dd>{device.controllerSite || <Dash />}</dd>
                <dt>MAC address</dt>
                <dd className="mono">{device.baseMac || <Dash />}</dd>
              </>
            ) : null}
            {isCloud ? null : (
              <>
                {isController(device.polledVia) ? null : device.polledVia === "gnmi" ? (
                  <>
                    <dt>gNMI</dt>
                    <dd>{device.gnmiCredentialName ? <>with {credentialName("gnmi", device.gnmiCredentialName)}</> : <Dash />}</dd>
                  </>
                ) : (
                  <>
                    <dt>SNMP</dt>
                    <dd>
                      {device.snmpVersion || <Dash />}
                      {device.snmpCredentialName ? <> with {credentialName("snmp", device.snmpCredentialName)}</> : ""}
                    </dd>
                  </>
                )}
                {sshCredential ? (
                  <>
                    <dt>SSH sign-in</dt>
                    <dd>with {credentialName("ssh", sshCredential.name)}</dd>
                  </>
                ) : null}
                <dt>Uptime</dt>
                <dd>{duration(device.uptimeSeconds)}</dd>
              </>
            )}
            <dt>First seen</dt>
            <dd>
              <When at={device.firstSeenAt} exact />
            </dd>
            <dt>Last answered</dt>
            <dd>
              <When at={device.lastSeenAt} exact />
            </dd>
            <dt>Last polled</dt>
            <dd>
              <When at={device.lastPolledAt} exact />
            </dd>
            {device.status === "reachable" ? (
              <>
                <dt>TCP</dt>
                <dd>
                  Answers on {device.tcpAnswer || "a management port"}, but neither SNMP nor SSH answered. Check the credentials and the device&apos;s access
                  lists.
                </dd>
              </>
            ) : null}
            {isCloud ? null : (
              <>
                <dt>SSH host key</dt>
                <dd className="mono">
                  {device.sshHostKey || <Dash />}
                  {device.sshHostKey && isAdmin ? (
                    <div>
                      <ConfirmButton
                        label="Forget host key"
                        className="btn btn-small gap-top"
                        question="Forget the stored SSH host key? The next SSH connection will trust whatever key the device presents."
                        onConfirm={() => run(() => post(`/devices/${device.id}/clear-host-key`), "The host key was cleared.")}
                      />
                    </div>
                  ) : null}
                </dd>
              </>
            )}
          </dl>
          {isCloud ? (
            device.sysDescr ? (
              <p className="muted small gap-top">{device.sysDescr}</p>
            ) : null
          ) : (
            <details className="gap-top">
              <summary>sysDescr</summary>
              <pre>{device.sysDescr || "—"}</pre>
            </details>
          )}
        </section>
      </div>

      <NerdGramFactsCard device={device} connections={data.nerdgramConnections} isAdmin={isAdmin} />
      {data.componentCount > 0 ? <HardwareCard deviceId={device.id} count={data.componentCount} gnmi={device.polledVia === "gnmi"} /> : null}
      {data.redundancy.length > 0 ? <RedundancyCard deviceId={device.id} items={data.redundancy} /> : null}
      {data.ipsecTunnels.length > 0 ? <IpsecTunnelsCard deviceId={device.id} items={data.ipsecTunnels} /> : null}
      {data.spanningTree ? <SpanningTreeCard deviceId={device.id} tree={data.spanningTree} /> : null}
      {data.accessPointCount > 0 ? <AccessPointsCard deviceId={device.id} count={data.accessPointCount} down={data.accessPointsDown} /> : null}
      {data.virtualMachineCount > 0 ? <VirtualMachinesCard deviceId={device.id} count={data.virtualMachineCount} down={data.virtualMachinesDown} /> : null}
      {data.configCount > 0 || data.configBackups ? <ConfigCard deviceId={device.id} deviceName={device.name} /> : null}

      <section className="card">
        <div className="card-head">
          <h2>Neighbors ({neighbors.length})</h2>
          <ExportLink href={`/api/devices/${device.id}/export.csv?table=neighbors`} name="Export the neighbors as CSV" small />
        </div>
        {neighbors.length === 0 ? (
          <Empty>No CDP or LLDP neighbors were reported.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Local interface</th>
                  <th>Neighbor</th>
                  <th>Remote interface</th>
                  <th>Address</th>
                  <th>Platform</th>
                  <th>Learned by</th>
                </tr>
              </thead>
              <tbody>
                {neighborPages.shown.map((item, index) => (
                  <tr key={index}>
                    <td>{item.localInterface}</td>
                    <td>
                      {item.knownDeviceId ? (
                        <Link to={`/devices/${item.knownDeviceId}`}>{item.remoteName || item.remoteIp}</Link>
                      ) : (
                        item.remoteName || item.accessPoint?.name || item.remoteChassisId || "—"
                      )}
                      {item.accessPoint ? (
                        <div className="muted small">
                          Access point of <Link to={`/devices/${item.accessPoint.controllerId}`}>{item.accessPoint.controllerName}</Link>
                        </div>
                      ) : null}
                      {item.virtualMachine ? <VirtualMachineOn machine={item.virtualMachine} /> : null}
                      {item.identified ? <IdentifiedAs identified={item.identified} address={item.remoteIp} /> : null}
                    </td>
                    <td>{item.remoteInterface || <Dash />}</td>
                    <td className="mono">
                      {item.remoteIp || <Dash />}
                      {item.remoteIpSource ? <div className="muted small">found by {item.remoteIpSource === "arp" ? "ARP" : "DNS"}</div> : null}
                    </td>
                    <td className="small">
                      {item.accessPoint?.model || item.remotePlatform || <Dash />}
                      {item.accessPoint?.serial ? <div className="muted">serial {item.accessPoint.serial}</div> : null}
                    </td>
                    <td>
                      <span className="pill">
                        {item.protocol.toUpperCase()} · {item.source === "controller" ? "Controller" : item.source.toUpperCase()}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager state={neighborPages.state} total={neighborPages.total} label="Neighbor pages" />
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Routing peers ({routingPeers.length})</h2>
          <ExportLink href={`/api/devices/${device.id}/export.csv?table=routingPeers`} name="Export the routing peers as CSV" small />
        </div>
        {routingPeers.length === 0 ? (
          <Empty>No OSPF, BGP, EIGRP, or IS-IS neighbors were reported.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Protocol</th>
                  <th>Local interface</th>
                  <th>Neighbor address</th>
                  {hasPeerVrf ? <th>VRF</th> : null}
                  <th>Router ID</th>
                  {hasLocalId ? <th>Own router ID</th> : null}
                  <th>AS</th>
                  <th>State</th>
                  <th>Learned by</th>
                </tr>
              </thead>
              <tbody>
                {peerPages.shown.map((item, index) => (
                  <tr key={index}>
                    <td>{peerProtocol(item)}</td>
                    <td>{item.localInterface || <Dash />}</td>
                    <td className="mono">
                      {item.knownDeviceId && item.remoteAddress ? <Link to={`/devices/${item.knownDeviceId}`}>{item.remoteAddress}</Link> : item.remoteAddress || <Dash />}
                      {isLinkLocal(item.remoteAddress) ? <span className="small"> link-local</span> : null}
                    </td>
                    {hasPeerVrf ? <td className="small">{item.vrf || <Dash />}</td> : null}
                    <td className="mono">{item.knownDeviceId && !item.remoteAddress ? <Link to={`/devices/${item.knownDeviceId}`}>{item.remoteId}</Link> : item.remoteId || <Dash />}</td>
                    {hasLocalId ? <td className="mono">{item.localId || <Dash />}</td> : null}
                    <td>{item.remoteAs ?? <Dash />}</td>
                    <td>
                      <StatusPill status={item.up ? "up" : "down"} /> <span className="small">{item.state}</span>
                    </td>
                    <td>
                      <span className="pill">{item.source.toUpperCase()}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager state={peerPages.state} total={peerPages.total} label="Routing peer pages" />
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Links ({links.length})</h2>
          <ExportLink href={`/api/devices/${device.id}/export.csv?table=links`} name="Export the links as CSV" small />
        </div>
        <p className="muted small">
          The links NerdGram draws for this device. Cloud, CDP, and LLDP links are solid. Routing and shared-subnet links are inferred and drawn dashed: a
          device NerdPoll does not see may sit between the two ends. A port-channel is one link, with its member ports listed under each end.
        </p>
        {links.length === 0 ? (
          <Empty>No links.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Kind</th>
                  <th>Local interface</th>
                  <th>Other end</th>
                  <th>Its interface</th>
                  <th>Label</th>
                </tr>
              </thead>
              <tbody>
                {linkPages.shown.map((item, index) => (
                  <tr key={index}>
                    <td>
                      <span className="pill">
                        {LINK_KIND[item.kind]}
                        {item.inferred ? " · inferred" : ""}
                      </span>
                    </td>
                    <td>
                      {item.localInterface}
                      {item.members.length > 0 ? <div className="muted small">{item.members.map((pair) => pair.localInterface).join(", ")}</div> : null}
                    </td>
                    <td>{item.remoteDeviceId ? <Link to={`/devices/${item.remoteDeviceId}`}>{item.remoteName}</Link> : item.remoteName}</td>
                    <td>
                      {item.remoteInterface}
                      {item.members.length > 0 && item.members.map((pair) => pair.remoteInterface).join(", ") !== item.remoteInterface ? (
                        <div className="muted small">{item.members.map((pair) => pair.remoteInterface).join(", ")}</div>
                      ) : null}
                    </td>
                    <td className="small">
                      {item.label || (item.blocked.length > 0 ? null : <Dash />)}
                      {item.blocked.length > 0 ? <div className="muted">Blocked by spanning tree at {item.blocked.length === 2 ? "both ends" : item.blocked[0] === "local" ? "this end" : "the other end"}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager state={linkPages.state} total={linkPages.total} label="Link pages" />
      </section>

      {vlans.length > 0 ? (
        <section className="card">
          <div className="card-head">
            <h2>VLANs ({vlans.length})</h2>
            <ExportLink href={`/api/devices/${device.id}/export.csv?table=vlans`} name="Export the VLANs as CSV" small />
          </div>
          <p className="muted small">The VLANs this switch has, the access ports in each, and the trunks that carry it. NerdGram writes the VLANs a link carries on its label.</p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>VLAN</th>
                  <th>Name</th>
                  <th>Access ports</th>
                  <th>Trunks</th>
                </tr>
              </thead>
              <tbody>
                {vlanPages.shown.map((vlan) => {
                  const access = interfaces.filter((item) => item.switchport?.mode === "access" && item.switchport.accessVlan === vlan.id);
                  const trunks = interfaces.filter((item) => item.switchport?.mode === "trunk" && !item.memberOf && carriesVlan(item.switchport, vlan.id));
                  return (
                    <tr key={vlan.id}>
                      <td className="mono">{vlan.id}</td>
                      <td>{vlan.name || <Dash />}</td>
                      <td className="small">{access.map((item) => item.name).join(", ") || <Dash />}</td>
                      <td className="small">{trunks.map((item) => item.name).join(", ") || <Dash />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pager state={vlanPages.state} total={vlanPages.total} label="VLAN pages" />
        </section>
      ) : null}

      {device.endpointCount > 0 ? <EndpointsCard deviceId={device.id} count={device.endpointCount} byController={isController(device.polledVia)} /> : null}

      <CryptographyCard deviceId={device.id} />
      <CloudTunnelsView deviceId={device.id} compact />

      <HistoryCard deviceId={device.id} lastSeenAt={device.lastSeenAt} />

      <section className="card">
        <div className="card-head">
          <h2>Interfaces ({interfaces.length})</h2>
          <div className="toolbar">
            <label className="check small">
              <input type="checkbox" checked={onlyActive} onChange={(event) => setOnlyActive(event.target.checked)} />
              Only up or addressed
            </label>
            <ExportLink href={`/api/devices/${device.id}/export.csv?table=interfaces`} name="Export the interfaces as CSV" title="Every interface, whatever the filter" small />
          </div>
        </div>
        {hasCabling ? (
          <p className="small muted cabling-note">
            {`Cabling checked against ${cableChecks.map((check) => check.mapPath).filter((path, index, all) => all.indexOf(path) === index).join(", ")} `}
            <When at={cableChecks.map((check) => check.checkedAt!).sort().at(-1)} prefix="" />
            {`: ${cablingDifferences === 0 ? "no port differs from the map" : `${cablingDifferences} port${cablingDifferences === 1 ? " differs" : "s differ"} from the map`}${cablingUnseen ? `, ${cablingUnseen} recorded cable${cablingUnseen === 1 ? "" : "s"} not seen` : ""}.`}
          </p>
        ) : null}
        <DevicePlanFindings checks={plans.data?.items ?? []} />
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Name</th>
                <th>Description</th>
                <th>Status</th>
                <th>Speed</th>
                <th>Addresses</th>
                {hasVrf ? <th>VRF</th> : null}
                {hasBundles ? <th>Port-channel</th> : null}
                {hasSwitchports ? <th>VLANs</th> : null}
                <th>MAC</th>
                {hasCabling ? <th>Cabling</th> : null}
              </tr>
            </thead>
            <tbody>
              {interfacePages.shown.map((item) => (
                <tr key={item.ifIndex}>
                  <td className="muted">{item.ifIndex}</td>
                  <td>{item.name}</td>
                  <td className="small">{item.alias || (item.descr !== item.name ? item.descr : "") || <Dash />}</td>
                  <td>
                    <StatusPill status={item.adminStatus === "down" ? "disabled" : item.operStatus} />
                  </td>
                  <td>{speed(item.speedMbps)}</td>
                  <td className="mono small">{[...item.ipv4, ...item.ipv6].map((address) => `${address.address}/${address.prefix}`).join(", ") || <Dash />}</td>
                  {hasVrf ? <td className="small">{item.vrf || <Dash />}</td> : null}
                  {hasBundles ? (
                    <td className="small">
                      {item.memberOf
                        ? `Member of ${item.memberOf}`
                        : bundleSizes.has(item.name)
                          ? `${bundleSizes.get(item.name)} member${bundleSizes.get(item.name) === 1 ? "" : "s"}`
                          : <Dash />}
                    </td>
                  ) : null}
                  {hasSwitchports ? <td className="small">{switchportText(item.switchport, vlanNames)}</td> : null}
                  <td className="mono small">{item.mac || <Dash />}</td>
                  {hasCabling ? (
                    <td className="small">
                      <PortCabling findings={portFindings.get(item.name.toLowerCase()) ?? []} />
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length === 0 ? <Empty>No interfaces.</Empty> : null}
        </div>
        <Pager state={interfacePages.state} total={interfacePages.total} label="Interface pages" />
      </section>
      {editing ? <EditDevice device={device} onClose={() => setEditing(false)} onSaved={() => void run(async () => setEditing(false), "Saved.")} /> : null}
    </>
  );
}

/** Hex digits of a MAC address or part of one, so aa:bb, aa-bb, and aabb.cc all match. */
const macDigits = (text: string) => text.toLowerCase().replace(/[^0-9a-f]/g, "");

/** The hosts the switch learned on its access ports (endpoint collection, off by default per network). */
/** The most changes the device page lists; the rest are on the Changes page. */
const HISTORY_SHOWN = 10;

/** The device's most recent changes, its own and those of links that reach it. */
function HistoryCard({ deviceId, lastSeenAt }: { deviceId: number; lastSeenAt: string | null }) {
  const { data, error } = useLoad(() => get<ChangeList>(`/changes${query({ deviceId, pageSize: HISTORY_SHOWN })}`), [deviceId, lastSeenAt]);
  return (
    <section className="card">
      <div className="card-head">
        <h2>History{data ? ` (${data.total})` : ""}</h2>
        {data && data.total > 0 ? (
          <Link to={`/changes${query({ deviceId, range: "all" })}`} className="btn btn-small">
            All changes
          </Link>
        ) : null}
      </div>
      <Banner>{error}</Banner>
      {!data && !error ? <Empty>Loading history…</Empty> : null}
      {data && data.items.length === 0 ? <Empty>No changes recorded. Each scan of the device&apos;s network adds what changed since the scan before.</Empty> : null}
      {data && data.items.length > 0 ? <ChangeTable items={data.items} showDevice={false} /> : null}
      {data && data.total > data.items.length ? (
        <p className="muted small">
          The latest {data.items.length} of {data.total}. <Link to={`/changes${query({ deviceId, range: "all" })}`}>See them all</Link>.
        </p>
      ) : null}
    </section>
  );
}

function EndpointsCard({ deviceId, count, byController }: { deviceId: number; count: number; byController: boolean }) {
  const { data, error } = useLoad(() => get<{ items: Endpoint[] }>(`/devices/${deviceId}/endpoints`), [deviceId, count]);
  const [filter, setFilter] = useState("");
  const items = data?.items ?? [];
  const needle = filter.trim().toLowerCase();
  const digits = macDigits(needle);
  const shown = needle
    ? items.filter(
        (item) =>
          item.interface.toLowerCase().includes(needle) ||
          String(item.vlan) === needle ||
          item.ips.some((ip) => ip.includes(needle)) ||
          item.identified?.name.toLowerCase().includes(needle) ||
          item.virtualMachine?.name.toLowerCase().includes(needle) ||
          // A MAC search has a separator or four hex digits: "10" alone is a VLAN or a port, not part of every MAC with a 10 in it.
          (/^[0-9a-f:.-]+$/.test(needle) && (digits.length >= 4 || (digits.length >= 2 && /[:.-]/.test(needle))) && macDigits(item.mac).includes(digits)),
      )
    : items;
  const edgePages = usePaged(data ? shown : undefined, undefined, [needle]);
  return (
    <section className="card">
      <div className="card-head">
        <h2>Endpoints ({count})</h2>
        <div className="toolbar">
          <input
            className="input"
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Port, VLAN, MAC, or IP"
            aria-label="Filter endpoints"
          />
          <ExportLink href={`/api/devices/${deviceId}/export.csv?table=endpoints`} name="Export the endpoints as CSV" title="Every endpoint, whatever the filter" small />
        </div>
      </div>
      <p className="muted small">
        {byController
          ? "Wired hosts the controller lists on this device's ports, with the IP addresses it knows for them."
          : "Hosts this switch learned on its access ports, with the IP addresses the ARP tables of the network's routers gave them. Uplinks, trunks, and port-channels are left out."}
      </p>
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Port</th>
              <th>VLAN</th>
              <th>MAC</th>
              <th>IP address</th>
              <th>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {edgePages.shown.map((item) => (
              <tr key={`${item.mac}/${item.vlan}`}>
                <td>{item.interface}</td>
                <td className="mono">{item.vlan || <Dash />}</td>
                <td className="mono small">{item.mac}</td>
                <td className="small">
                  {item.ips.length > 0 ? <span className="mono">{item.ips.join(", ")}</span> : <Dash />}
                  {item.virtualMachine ? <VirtualMachineOn machine={item.virtualMachine} /> : null}
                  {item.identified ? <IdentifiedAs identified={item.identified} address={item.ips[0]!} /> : null}
                </td>
                <td className="small" title={`First seen ${dateTime(item.firstSeenAt)}`}>
                  {relativeTime(item.lastSeenAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && shown.length === 0 ? <Empty>{needle ? "No endpoint matches the filter." : "No endpoints."}</Empty> : null}
      </div>
      <Pager state={edgePages.state} total={edgePages.total} label="Endpoint pages" />
    </section>
  );
}

/** What the cloud provider says about the resource: its ID, account or subscription, region or location, facts, and routes. */
function CloudCard({ device, cloud }: { device: Device; cloud: CloudDetails }) {
  const facts = Object.entries(cloud.facts).filter(([, value]) => value !== "");
  const routePages = usePaged(cloud.routes);
  return (
    <section className="card">
      <h2>Cloud</h2>
      <dl className="facts">
        <dt>Resource ID</dt>
        <dd className="mono">{device.cloudResourceId}</dd>
        <dt>{device.polledVia === "azure" ? "Subscription" : device.polledVia === "gcp" ? "Project" : "Account"}</dt>
        <dd className="mono">{device.cloudAccount || <Dash />}</dd>
        <dt>{device.polledVia === "azure" ? "Location" : device.polledVia === "gcp" ? "Region or zone" : "Region"}</dt>
        <dd>{device.cloudRegion || <Dash />}</dd>
        {facts.map(([key, value]) => (
          <Fragment key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </Fragment>
        ))}
      </dl>
      {cloud.routes.length > 0 ? (
        <>
          <h3 className="gap-top">Routes ({cloud.routes.length})</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Route table</th>
                  <th>Destination</th>
                  <th>Target</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {routePages.shown.map((route, index) => (
                  <tr key={index}>
                    <td className="small">{route.table}</td>
                    <td className="mono small">{route.destination || <Dash />}</td>
                    <td className="mono small">{route.target || <Dash />}</td>
                    <td className="small">{route.state || <Dash />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager state={routePages.state} total={routePages.total} label="Route pages" />
        </>
      ) : null}
    </section>
  );
}

function EditDevice({ device, onClose, onSaved }: { device: Device; onClose: () => void; onSaved: () => void }) {
  const [role, setRole] = useState(device.role);
  const [site, setSite] = useState(device.site);
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      setError("");
      try {
        await patch(`/devices/${device.id}`, { role, site });
        onSaved();
      } catch (failure) {
        setError(errorText(failure));
      }
    });
  };
  return (
    <Modal title={`Edit ${device.name}`} onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Role" hint="Used for the device's shape in NerdGram.">
            <input list="roles" value={role} onChange={(event) => setRole(event.target.value)} maxLength={40} />
            <datalist id="roles">
              {["router", "switch", "firewall", "wireless", "server", "load balancer", "power", "phone", "host"].map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
          </Field>
          <Field label="Site">
            <input value={site} onChange={(event) => setSite(event.target.value)} maxLength={80} />
          </Field>
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save device"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

const KNOWN_RATING: Record<KnownCrypto["tone"], string> = { ok: "Current", warn: "Weak", bad: "Unprotected", "": "Noted" };

/**
 * The device's cryptography: what crypto scans found on its management
 * address (#88, #89), and what discovery already knows (SNMP protection, the
 * pinned SSH host key, cloud VPN IKE versions). Shown once either has something.
 */
function CryptographyCard({ deviceId }: { deviceId: number }) {
  const endpoints = useLoad(() => get<{ items: CryptoEndpoint[]; total: number }>(`/crypto/endpoints${query({ deviceId, pageSize: 100 })}`), [deviceId]);
  const known = useLoad(() => get<{ items: KnownCrypto[]; total: number }>(`/crypto/known${query({ deviceId })}`), [deviceId]);
  const [open, setOpen] = useState<number | null>(null);
  const items = endpoints.data?.items ?? [];
  const facts = known.data?.items ?? [];
  const endpointPages = usePaged(endpoints.data?.items);
  if (items.length === 0 && facts.length === 0) return null;
  const tls = items.filter((item) => item.tls).length;
  const ssh = items.filter((item) => item.ssh).length;
  return (
    <section className="card" aria-labelledby="device-crypto">
      <div className="card-head">
        <h2 id="device-crypto">Cryptography ({items.length + facts.length})</h2>
        <Link className="btn btn-small" to={`/crypto?deviceId=${deviceId}&tab=${items.length ? "endpoints" : "known"}`}>
          Open in Crypto inventory
        </Link>
      </div>
      {facts.length ? (
        <>
          <h3 className="crypto-stats-head">From discovery</h3>
          <ul className="crypto-known-list">
            {facts.map((fact, index) => (
              <li key={`${fact.kind}-${index}`}>
                <div className="crypto-known-what">
                  <strong>{fact.subject}</strong>
                  <span className={pillClass(fact.tone)}>{KNOWN_RATING[fact.tone]}</span>
                </div>
                <span className={fact.kind === "sshHostKey" ? "mono small crypto-fingerprint" : "small"}>{fact.detail}</span>
                {fact.advice ? <span className="muted small">{fact.advice}</span> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {items.length ? (
        <>
          <h3 className="crypto-stats-head">From crypto scans</h3>
          <p className="muted small">
            The ports at this device&apos;s addresses that answered the last crypto scan: {tls} speak{tls === 1 ? "s" : ""} TLS, {ssh} SSH.
          </p>
          <div className="table-wrap">
            <table className="crypto-table">
              <thead>
                <tr>
                  <th>Port</th>
                  <th>TLS versions</th>
                  <th>A modern client gets</th>
                  <th>Certificate or host keys</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {endpointPages.shown.map((endpoint) => (
                  <tr key={endpoint.id} className={endpoint.tls || endpoint.ssh ? undefined : "crypto-row-plain"}>
                    <td>
                      <span className="mono">{endpoint.device?.interface ? place(endpoint.address, endpoint.port, endpoint.transport) : endpoint.port}</span>
                      <div className="muted small">{[endpoint.service, endpoint.device?.interface].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td>{endpoint.tls ? <VersionChips versions={endpoint.tlsVersions} /> : <Dash />}</td>
                    <td>
                      <NegotiatedCell endpoint={endpoint} />
                    </td>
                    <td>{endpoint.ssh ? <HostKeysCell endpoint={endpoint} /> : <CertificateCell cert={endpoint.certificate} endpoint={endpoint} />}</td>
                    <td className="actions">
                      <button type="button" className="btn btn-small" onClick={() => setOpen(endpoint.id)} aria-label={`Details of ${place(endpoint.address, endpoint.port, endpoint.transport)}`}>
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager state={endpointPages.state} total={endpointPages.total} label="Crypto endpoint pages" />
        </>
      ) : null}
      {open !== null ? <EndpointDetail endpointId={open} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}
