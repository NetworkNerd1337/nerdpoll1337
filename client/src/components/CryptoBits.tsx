import { Fragment } from "react";
import { Link } from "react-router-dom";
import { get } from "../lib/api";
import {
  chosenList,
  ikeTone,
  ikeVersionTone,
  isPostQuantumKe,
  v1Text,
  v1Tone,
  DTLS_VERSIONS,
  QUIC_TLS_VERSIONS,
  quicLabel,
  expiryText,
  expiryTone,
  hostKeyText,
  hostKeyTone,
  isPostQuantumKex,
  keyText,
  keyTone,
  pillClass,
  place,
  sanText,
  signatureText,
  shortFingerprint,
  signatureTone,
  sshKexSummary,
  starttlsOf,
  trustOf,
  versionLabel,
  versionTone,
  ALL_VERSIONS,
} from "../lib/crypto";
import { dateTime } from "../lib/format";
import type { AddressHolder, CertificateEndpoint, CryptoCertificate, CryptoEndpoint, IkeFound, SshHostKey, TlsGroup } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, Dash, DownloadLink, Empty, Modal, When } from "./ui";

/** A list's search without its page: what a CSV export of the whole filtered list takes. */
export function withoutPaging(search: Record<string, string | number | undefined>): Record<string, string | number | undefined> {
  return Object.fromEntries(Object.entries(search).filter(([key]) => key !== "page" && key !== "pageSize"));
}

/**
 * The device that holds an address, with the port that has it when it is not the management address (#253); or, when
 * several devices hold it, each of them.
 */
export function HeldBy({ device, heldBy }: { device: { id: number; name: string; interface?: string } | null; heldBy: AddressHolder[] }) {
  if (device) {
    return (
      <>
        <Link to={`/devices/${device.id}`}>{device.name}</Link>
        {device.interface ? ` · ${device.interface}` : ""}
      </>
    );
  }
  if (heldBy.length === 0) return null;
  return (
    <span title="More than one device has this address in the network, so NerdPoll chooses none of them">
      held by {heldBy.length} devices:{" "}
      {heldBy.map((item, index) => (
        <Fragment key={item.id}>
          {index > 0 ? ", " : ""}
          <Link to={`/devices/${item.id}`}>{item.name}</Link>
        </Fragment>
      ))}
    </span>
  );
}

/** The TLS versions an endpoint takes, newest first, each colored by how it reads today. */
export function VersionChips({ versions }: { versions: string[] }) {
  if (versions.length === 0) return <Dash />;
  return (
    <span className="chips tight" aria-label={`TLS versions: ${versions.map(versionLabel).join(", ")}`}>
      {versions.map((version) => (
        <span key={version} className={`${pillClass(versionTone(version))} crypto-version`} title={versionTone(version) === "bad" ? "Deprecated (RFC 8996)" : undefined}>
          {versionLabel(version)}
        </span>
      ))}
    </span>
  );
}

/** A key exchange group; a post-quantum one is marked in words and color. */
export function GroupChip({ group, negotiated }: { group: TlsGroup | { name: string; postQuantum: boolean }; negotiated?: boolean }) {
  return (
    <span className={`pill ${group.postQuantum ? "pill-pq" : ""}${negotiated ? " crypto-negotiated" : ""}`} title={group.postQuantum ? "Post-quantum key exchange (ML-KEM)" : undefined}>
      {group.postQuantum ? <span className="pq-mark">PQ</span> : null}
      {group.name}
    </span>
  );
}

export function TrustPill({ endpoint }: { endpoint: CryptoEndpoint }) {
  const trust = trustOf(endpoint);
  if (trust.label === "—") return <Dash />;
  return (
    <span className={pillClass(trust.tone)} title={trust.detail}>
      {trust.label}
    </span>
  );
}

/** A certificate in a table cell: its name, key, and expiry. */
export function CertificateCell({ cert, endpoint }: { cert: CryptoCertificate | null; endpoint?: CryptoEndpoint }) {
  // The trust pill sits under the certificate it is about, so the table stays narrow enough for a laptop screen.
  const trust = endpoint && endpoint.tls ? (
    <span>
      <TrustPill endpoint={endpoint} />
    </span>
  ) : null;
  if (!cert) return trust ? <div className="crypto-cert-cell">{trust}</div> : <Dash />;
  const expiry = expiryTone(cert.notAfter);
  return (
    <div className="crypto-cert-cell">
      <span className="crypto-cert-name">{cert.commonName || cert.subject || "(no name)"}</span>
      <span className="small">
        <span className={keyTone(cert) ? "text-bad" : "muted"}>{keyText(cert)}</span>
        <span className="muted"> · </span>
        <span className={`nowrap-text ${expiry ? `text-${expiry}` : "muted"}`} title={dateTime(cert.notAfter)}>
          {expiryText(cert.notAfter)}
        </span>
      </span>
      {trust}
    </div>
  );
}

/** A suite name that may break after each underscore, so a long TLS 1.2 name does not widen its table. */
export function SuiteName({ name }: { name: string }) {
  const parts = name.split("_");
  return (
    <>
      {parts.map((part, index) => (
        <span key={index}>
          {part}
          {index < parts.length - 1 ? (
            <>
              _<wbr />
            </>
          ) : null}
        </span>
      ))}
    </>
  );
}

/** An SSH endpoint in a table cell: its software and whether its key exchange is post-quantum. */
export function SshCell({ endpoint }: { endpoint: CryptoEndpoint }) {
  const kex = sshKexSummary(endpoint);
  return (
    <div className="crypto-cert-cell">
      <span className="small">
        <span className="pill pill-accent crypto-proto">SSH</span> <span className="mono">{endpoint.sshSoftware || "(no name)"}</span>
      </span>
      {endpoint.sshAlgorithms ? (
        <span className="chips tight">
          <span className={kex.tone === "pq" ? "pill pill-pq" : "pill"}>
            {kex.tone === "pq" ? <span className="pq-mark">PQ</span> : null}
            {kex.label}
          </span>
          {endpoint.sshLegacy.length ? (
            <span className="pill pill-bad" title={endpoint.sshLegacy.join(", ")}>
              {endpoint.sshLegacy.length} legacy
            </span>
          ) : null}
        </span>
      ) : (
        <span className="small text-warn">{endpoint.note || "Its algorithms could not be read."}</span>
      )}
    </div>
  );
}

/** SSH host keys in a table cell: type and size, the start of each fingerprint, and which one discovery pinned. */
export function HostKeysCell({ endpoint }: { endpoint: CryptoEndpoint }) {
  if (endpoint.hostKeys.length === 0) {
    return <span className="muted small">{endpoint.hostKeyNotes.length ? "Not read" : "—"}</span>;
  }
  return (
    <ul className="crypto-host-keys">
      {endpoint.hostKeys.map((key) => (
        <li key={key.id}>
          <span className={hostKeyTone(key) ? "text-bad" : undefined}>{hostKeyText(key)}</span>
          {key.pinned ? (
            <span className="pill pill-ok crypto-pin" title="Discovery pinned this key when it signed in over SSH">
              Pinned
            </span>
          ) : null}
          <span className="mono small muted crypto-fingerprint" title={key.fingerprint}>
            {shortFingerprint(key.fingerprint)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** SSH algorithm names as chips: post-quantum key exchange marked PQ, anything past its time marked in red. */
export function SshAlgorithmChips({ names, legacy }: { names: string[]; legacy: string[] }) {
  if (names.length === 0) return <span className="muted">None offered</span>;
  return (
    <div className="chips">
      {names.map((name) => {
        const pq = isPostQuantumKex(name);
        const old = legacy.includes(name);
        return (
          <span
            key={name}
            className={`pill mono crypto-algorithm${pq ? " pill-pq" : old ? " pill-bad" : ""}`}
            title={pq ? "Post-quantum hybrid key exchange" : old ? "Past its time: a client that asks for it gets it" : undefined}
          >
            {pq ? <span className="pq-mark">PQ</span> : null}
            {name}
            {old ? <span className="sr-only"> (legacy)</span> : null}
          </span>
        );
      })}
    </div>
  );
}

function HostKeyBlock({ hostKey }: { hostKey: SshHostKey }) {
  return (
    <article className="crypto-chain-item">
      <header>
        <span className="crypto-chain-step" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="5" cy="8" r="3" />
            <path d="M8 8h7M12.5 8v2.5M15 8v2" />
          </svg>
        </span>
        <div>
          <strong className={hostKeyTone(hostKey) ? "text-bad" : undefined}>{hostKeyText(hostKey)}</strong>
          <div className="muted small">
            <span className="mono">{hostKey.type}</span>, read with <span className="mono">{hostKey.algorithm}</span>
          </div>
        </div>
        {hostKey.pinned ? (
          <span className="pill pill-ok" title="Discovery pinned this key when it signed in over SSH">
            Pinned by discovery
          </span>
        ) : null}
      </header>
      <dl className="facts">
        <dt>SHA-256</dt>
        <dd className="mono small crypto-fingerprint">{hostKey.fingerprint}</dd>
        <dt>First seen</dt>
        <dd>
          <When at={hostKey.firstSeenAt} exact />
        </dd>
      </dl>
    </article>
  );
}

/** Everything a crypto scan read from an SSH server: its software, algorithm lists, and host keys. */
function SshSections({ endpoint }: { endpoint: CryptoEndpoint }) {
  const algorithms = endpoint.sshAlgorithms;
  // The strict key exchange and extension markers are not key exchanges.
  const kex = (algorithms?.kex ?? []).filter((name) => !/^(kex-strict-[cs]-v00@openssh\.com|ext-info-[cs])$/.test(name));
  const pinned = endpoint.pinnedHostKey;
  return (
    <>
      <section className="crypto-section">
        <h3>SSH server</h3>
        <dl className="facts">
          <dt>Identification</dt>
          <dd className="mono small">{endpoint.sshBanner || <Dash />}</dd>
          <dt>Read as</dt>
          <dd className="small">
            <span className="mono">SSH-2.0-NerdPoll_crypto</span> <span className="muted">— no login is tried; each connection ends at the key exchange.</span>
          </dd>
          {endpoint.note ? (
            <>
              <dt>Note</dt>
              <dd className="text-warn">{endpoint.note}</dd>
            </>
          ) : null}
        </dl>
      </section>
      {algorithms ? (
        <>
          <section className="crypto-section">
            <h3>Key exchange ({kex.length})</h3>
            <SshAlgorithmChips names={kex} legacy={endpoint.sshLegacy} />
            {!endpoint.sshPostQuantum ? (
              <p className="muted small gap-top-small">No post-quantum key exchange: sessions recorded today could be decrypted by a future quantum computer. OpenSSH 9.0 and later offer one.</p>
            ) : null}
          </section>
          <section className="crypto-section">
            <h3>Host key algorithms ({algorithms.hostKey.length})</h3>
            <SshAlgorithmChips names={algorithms.hostKey} legacy={endpoint.sshLegacy} />
          </section>
          <section className="crypto-section crypto-two">
            <div>
              <h3>Ciphers ({algorithms.ciphers.length})</h3>
              <SshAlgorithmChips names={algorithms.ciphers} legacy={endpoint.sshLegacy} />
            </div>
            <div>
              <h3>MACs ({algorithms.macs.length})</h3>
              <SshAlgorithmChips names={algorithms.macs} legacy={endpoint.sshLegacy} />
            </div>
          </section>
          {endpoint.sshLegacy.length ? (
            <Banner kind="warn">
              Offers {endpoint.sshLegacy.length} algorithm{endpoint.sshLegacy.length === 1 ? "" : "s"} past {endpoint.sshLegacy.length === 1 ? "its" : "their"} time:{" "}
              <span className="mono">{endpoint.sshLegacy.join(", ")}</span>. A client that asks for one gets it; remove them from the server&apos;s configuration.
            </Banner>
          ) : null}
        </>
      ) : null}
      <section className="crypto-section">
        <h3>Host keys ({endpoint.hostKeys.length})</h3>
        {pinned ? (
          <p className={`small ${pinned.seen ? "text-ok" : endpoint.hostKeys.length ? "text-warn" : "muted"}`}>
            {pinned.seen
              ? "Discovery pinned one of these keys when it signed in over SSH: the server still presents it."
              : endpoint.hostKeys.length
                ? `Discovery pinned ${pinned.fingerprint}, which this scan did not see. If the key changed on purpose, forget it on the device's page.`
                : `Discovery pinned ${pinned.fingerprint}; this scan could read no key to compare.`}
          </p>
        ) : null}
        {endpoint.hostKeys.length ? (
          <div className="crypto-chain">
            {endpoint.hostKeys.map((hostKey) => (
              <HostKeyBlock key={hostKey.id} hostKey={hostKey} />
            ))}
          </div>
        ) : null}
        {endpoint.hostKeyNotes.length ? (
          <ul className="crypto-notes">
            {endpoint.hostKeyNotes.map((note) => (
              <li key={note.family}>
                <span className="mono">{note.family}</span> not read: {note.detail}.
              </li>
            ))}
          </ul>
        ) : null}
        {endpoint.hostKeys.length === 0 && endpoint.hostKeyNotes.length === 0 ? <p className="muted">No host key was read.</p> : null}
      </section>
    </>
  );
}

/** What a modern client gets: version, suite, and group. An SSH port shows its software instead. */
/** On a STARTTLS port: whether it switched to TLS, as a pill, with what happened on hover. */
export function StartTlsPill({ endpoint }: { endpoint: Pick<CryptoEndpoint, "starttls"> }) {
  const state = starttlsOf(endpoint.starttls);
  if (!state) return null;
  return (
    <span className={`${pillClass(state.tone)} crypto-proto`} title={state.detail}>
      {state.label}
    </span>
  );
}

/** What NerdPoll said to a STARTTLS service before TLS, and what came of it. */
function StartTlsSection({ endpoint }: { endpoint: CryptoEndpoint }) {
  const state = starttlsOf(endpoint.starttls);
  if (!endpoint.starttls || !state) return null;
  return (
    <section className="crypto-section">
      <h3>{endpoint.starttls.protocol === "rdp" ? "Before TLS" : "STARTTLS"}: what NerdPoll sent</h3>
      <ol className="crypto-sent">
        {endpoint.starttls.sent.map((line) => (
          <li key={line} className="mono small">
            {line}
          </li>
        ))}
      </ol>
      <p className={`small gap-top-small${state.tone === "bad" ? " crypto-plain-note" : " muted"}`}>{state.detail}</p>
      <p className="muted small">No sender, login, user name, password, or query is ever sent.</p>
    </section>
  );
}

export function NegotiatedCell({ endpoint }: { endpoint: CryptoEndpoint }) {
  if (endpoint.ike) return <IkeCell ike={endpoint.ike} />;
  if (endpoint.ssh) return <SshCell endpoint={endpoint} />;
  if (endpoint.starttls && endpoint.starttls.status !== "upgraded") return <span className="crypto-plain-note small">{starttlsOf(endpoint.starttls)!.detail.split(". ")[0]}.</span>;
  if (!endpoint.negotiated) return <span className="muted">{endpoint.tls ? "—" : endpoint.note || "Not TLS"}</span>;
  const group = endpoint.groups.find((item) => item.name === endpoint.negotiated!.group);
  return (
    <div className="crypto-cert-cell">
      <span className="small mono">
        <SuiteName name={endpoint.negotiated.suite} />
      </span>
      {endpoint.negotiated.group ? (
        <span>
          <GroupChip group={group ?? { name: endpoint.negotiated.group, postQuantum: /MLKEM/i.test(endpoint.negotiated.group) }} />
        </span>
      ) : null}
    </div>
  );
}

function CertificateBlock({ cert, position }: { cert: CryptoCertificate; position: number }) {
  return (
    <article className="crypto-chain-item">
      <header>
        <span className="crypto-chain-step" aria-hidden="true">
          {position + 1}
        </span>
        <div>
          <strong>{cert.commonName || cert.subject || "(no name)"}</strong>
          <div className="muted small">{position === 0 ? "The server's certificate" : cert.isCa ? "CA certificate" : "Intermediate"}</div>
        </div>
        <DownloadLink small href={`/api/crypto/certificates/${cert.id}/pem`}>Download PEM</DownloadLink>
      </header>
      <CertificateFacts cert={cert} />
    </article>
  );
}

/** What a certificate says, as the chain and a certificate's details show it. */
function CertificateFacts({ cert }: { cert: CryptoCertificate }) {
  return (
    <dl className="facts">
      <dt>Subject</dt>
      <dd className="mono small">{cert.subject || <Dash />}</dd>
      {cert.sans.length ? (
        <>
          <dt>Names</dt>
          <dd className="mono small">{cert.sans.map(sanText).join(", ")}</dd>
        </>
      ) : null}
      <dt>Issuer</dt>
      <dd className="mono small">{cert.issuer || <Dash />}</dd>
      <dt>Key</dt>
      <dd className={keyTone(cert) ? "text-bad" : undefined}>{keyText(cert)}</dd>
      <dt>Signature</dt>
      <dd className={signatureTone(cert.signatureAlgorithm) ? "text-bad" : undefined}>{signatureText(cert.signatureAlgorithm)}</dd>
      <dt>Valid</dt>
      <dd>
        {dateTime(cert.notBefore)} to {dateTime(cert.notAfter)}{" "}
        <span className={pillClass(expiryTone(cert.notAfter))}>{expiryText(cert.notAfter)}</span>
      </dd>
      <dt>Serial</dt>
      <dd className="mono small">{cert.serial}</dd>
      <dt>SHA-256</dt>
      <dd className="mono small crypto-fingerprint">{cert.fingerprint}</dd>
      <dt>Flags</dt>
      <dd>
        {cert.selfSigned ? <span className="pill">Self-signed</span> : null} {cert.isCa ? <span className="pill">CA</span> : null}
        {!cert.selfSigned && !cert.isCa ? <Dash /> : null}
      </dd>
    </dl>
  );
}

/** Where in an endpoint's chain a certificate sits: 0 is the server's own. */
function chainPlace(position: number): string {
  if (position === 0) return "Its own certificate";
  return position === 1 ? "In its chain: the CA that signed it" : `In its chain, ${position} steps up`;
}

/**
 * A certificate's details (#101): what it says, and every endpoint that sends it, as its own certificate or in its
 * chain. An endpoint's Details opens that endpoint; closing it comes back here.
 */
export function CertificateDetail({ certificateId, onClose, onEndpoint }: { certificateId: number; onClose: () => void; onEndpoint: (endpointId: number) => void }) {
  const { data, error } = useLoad(
    () => get<{ certificate: CryptoCertificate; endpoints: CertificateEndpoint[] }>(`/crypto/certificates/${certificateId}`),
    [certificateId],
  );
  const cert = data?.certificate;
  return (
    <Modal title={cert ? `Certificate · ${cert.commonName || cert.subject || "(no name)"}` : "Certificate"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      {!cert || !data ? (
        error ? null : <Empty>Loading the certificate…</Empty>
      ) : (
        <div className="stack crypto-detail">
          <div className="crypto-cert-head">
            <div className="chips tight">
              <span className={pillClass(expiryTone(cert.notAfter))}>{expiryText(cert.notAfter)}</span>
              <span className={keyTone(cert) ? "pill pill-bad" : "pill"}>{keyText(cert)}</span>
              {cert.isCa ? <span className="pill">CA</span> : null}
              {cert.selfSigned ? <span className="pill">Self-signed</span> : null}
            </div>
            <DownloadLink small href={`/api/crypto/certificates/${cert.id}/pem`}>Download PEM</DownloadLink>
          </div>
          <section className="crypto-section">
            <h3>What it says</h3>
            <CertificateFacts cert={cert} />
            <dl className="facts">
              <dt>First seen</dt>
              <dd>
                <When at={cert.firstSeenAt} exact />
              </dd>
              <dt>Last seen</dt>
              <dd>
                <When at={cert.lastSeenAt} exact />
              </dd>
            </dl>
          </section>
          <section className="crypto-section">
            <h3>Sent by ({data.endpoints.length})</h3>
            {data.endpoints.length ? (
              <div className="table-wrap">
                <table className="crypto-table crypto-cert-endpoints">
                  <thead>
                    <tr>
                      <th>Endpoint</th>
                      <th>Network</th>
                      <th>Sends it as</th>
                      <th>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.endpoints.map((endpoint) => (
                      <tr key={endpoint.id}>
                        <td>
                          <span className="mono">{place(endpoint.address, endpoint.port, endpoint.transport)}</span>
                          <div className="small">
                            <span className="muted">{endpoint.service}</span>
                            {endpoint.device || endpoint.heldBy.length > 0 ? (
                              <>
                                <span className="muted"> · </span>
                                <HeldBy device={endpoint.device} heldBy={endpoint.heldBy} />
                              </>
                            ) : null}
                          </div>
                        </td>
                        <td className="small">{endpoint.networkName}</td>
                        <td className="small">{chainPlace(endpoint.position)}</td>
                        <td className="actions">
                          <button
                            type="button"
                            className="btn btn-small"
                            onClick={() => onEndpoint(endpoint.id)}
                            aria-label={`Details of ${place(endpoint.address, endpoint.port, endpoint.transport)} in ${endpoint.networkName}`}
                          >
                            Details
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">No endpoint sends it now.</p>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

// --- UDP: IKE, DTLS, and QUIC (#93), QUIC (#332) --------------------------------------------

/** A UDP endpoint's protocol as a pill: IKE (with NAT-T on 4500), QUIC, or DTLS. */
export function UdpPill({ endpoint }: { endpoint: Pick<CryptoEndpoint, "transport" | "ike" | "quic" | "tls"> }) {
  if (endpoint.transport !== "udp") return null;
  if (endpoint.ike) {
    return (
      <span className="pill pill-udp crypto-proto" title={endpoint.ike.natT ? "IKE on UDP 4500, after the non-ESP marker (NAT traversal)" : "IKE on UDP"}>
        UDP · IKE{endpoint.ike.natT ? " NAT-T" : ""}
      </span>
    );
  }
  if (endpoint.quic) {
    return (
      <span className="pill pill-udp crypto-proto" title={`QUIC, which carries TLS 1.3 (RFC 9000, RFC 9001)${endpoint.quic.length ? `: ${endpoint.quic.map(quicLabel).join(", ")}` : ""}`}>
        UDP · QUIC
      </span>
    );
  }
  return (
    <span className="pill pill-udp crypto-proto" title="TLS over UDP (RFC 6347, RFC 9147)">
      UDP · DTLS
    </span>
  );
}

/** An IKE transform as a chip: ML-KEM marked PQ, a weak one (RFC 8247) in red. */
export function IkeChip({ name }: { name: string }) {
  const pq = isPostQuantumKe(name);
  const weak = ikeTone(name) === "bad";
  return (
    <span className={`pill mono crypto-algorithm${pq ? " pill-pq" : weak ? " pill-bad" : ""}`} title={pq ? "Post-quantum key exchange (ML-KEM, FIPS 203)" : weak ? "Weak: RFC 8247 says not to use it" : undefined}>
      {pq ? <span className="pq-mark">PQ</span> : null}
      {name}
      {weak ? <span className="sr-only"> (weak)</span> : null}
    </span>
  );
}

function IkeChips({ names, empty }: { names: string[]; empty: string }) {
  if (names.length === 0) return <span className="muted small">{empty}</span>;
  return (
    <span className="chips tight">
      {names.map((name) => (
        <IkeChip key={name} name={name} />
      ))}
    </span>
  );
}

/** The IKE versions a gateway answered in, IKEv1 in red. */
export function IkeVersionChips({ ike }: { ike: IkeFound }) {
  if (ike.versions.length === 0) return <Dash />;
  return (
    <span className="chips tight" aria-label={`IKE versions: ${ike.versions.join(", ")}`}>
      {ike.versions.map((version) => (
        <span key={version} className={`${pillClass(ikeVersionTone(version))} crypto-version`} title={version === "IKEv1" ? "Deprecated (RFC 9395)" : undefined}>
          {version}
        </span>
      ))}
    </span>
  );
}

/** An IKE endpoint in a table cell: the proposal a gateway chose, or what it said instead. */
export function IkeCell({ ike }: { ike: IkeFound }) {
  if (!ike.chosen) {
    const v1 = ike.v1?.chosen;
    return (
      <div className="crypto-cert-cell">
        <span className="small text-warn">{ike.versions.includes("IKEv1") ? "IKEv1 only: no IKEv2 proposal chosen" : ike.notes[0] || "No proposal chosen"}</span>
        {v1 ? <span className={`small mono${v1Tone(v1) ? " text-bad" : ""}`}>{v1Text(v1)}</span> : null}
      </div>
    );
  }
  return (
    <div className="crypto-cert-cell">
      <IkeChips names={chosenList(ike)} empty="—" />
      {ike.v1?.weak ? (
        <span className="small text-bad" title="The weakest IKEv1 transform it still takes">
          IKEv1 still takes {v1Text(ike.v1.weak)}
        </span>
      ) : null}
    </div>
  );
}

const IKE_TYPES: { key: keyof IkeFound["accepted"]; label: string; empty: string }[] = [
  { key: "encr", label: "Encryption", empty: "None listed" },
  { key: "prf", label: "Pseudorandom function", empty: "None listed" },
  { key: "integ", label: "Integrity", empty: "None: AEAD ciphers only" },
  { key: "ke", label: "Key exchange", empty: "None listed" },
  { key: "addke", label: "Additional key exchange (RFC 9370)", empty: "None: no ML-KEM hybrid" },
];

/** What IKE_SA_INIT and IKEv1 Main Mode showed of a VPN gateway: versions, the chosen proposal, each transform it takes, and IKEv1. */
function IkeSections({ ike }: { ike: IkeFound }) {
  return (
    <>
      <section className="crypto-section">
        <h3>IKE versions</h3>
        <div className="crypto-version-grid">
          {(["IKEv2", "IKEv1"] as const).map((version) => {
            const on = ike.versions.includes(version);
            // IKEv1 is asked on UDP 500 only: on 4500 it follows NAT detection in a Main Mode already under way.
            const tried = version === "IKEv2" || !ike.natT;
            return (
              <div key={version} className={`crypto-version-tile${on ? ` on tone-${ikeVersionTone(version) || "plain"}` : ""}`}>
                <strong>{version}</strong>
                <span>{on ? "Answered" : tried ? "No answer" : "Not asked"}</span>
              </div>
            );
          })}
        </div>
        <p className="muted small">
          {ike.natT ? "On UDP 4500, each message after the four zero bytes of the non-ESP marker (RFC 3948). " : ""}
          NerdPoll sent only the first message of each exchange and stopped at the gateway&apos;s answer: never IKE_AUTH, so no IKE SA or tunnel was made, and no
          key or certificate of the VPN was used.
        </p>
      </section>

      <section className="crypto-section">
        <h3>What it chose</h3>
        {ike.chosen ? (
          <>
            <IkeChips names={chosenList(ike)} empty="—" />
            <p className="muted small gap-top-small">
              From an IKE_SA_INIT offering every transform NerdPoll knows, AEAD and CBC, with ML-KEM as an additional key exchange.
              {ike.postQuantum ? " It takes ML-KEM: traffic recorded today stays safe from a future quantum computer." : " No ML-KEM: traffic recorded today could be decrypted by a future quantum computer."}
            </p>
          </>
        ) : (
          <p className="text-warn">It chose no IKEv2 proposal.</p>
        )}
      </section>

      {ike.enumerated ? (
        <section className="crypto-section">
          <h3>
            Each transform it takes
            {ike.incomplete ? <span className="pill pill-warn gap-left">Incomplete: some questions got no answer</span> : null}
          </h3>
          <dl className="crypto-ike-types">
            {IKE_TYPES.map((type) => (
              <div key={type.key} className="crypto-ike-type">
                <dt>{type.label}</dt>
                <dd>
                  <IkeChips names={ike.accepted[type.key]} empty={type.empty} />
                </dd>
              </div>
            ))}
          </dl>
          <p className="muted small gap-top-small">One IKE_SA_INIT per transform, offering it alone in a proposal the gateway otherwise takes.</p>
        </section>
      ) : null}

      {!ike.natT ? (
        <section className="crypto-section">
          <h3>IKEv1 Main Mode</h3>
          {ike.v1 && (ike.v1.chosen || ike.v1.weak) ? (
            <dl className="facts">
              <dt>It chose</dt>
              <dd className={ike.v1.chosen && v1Tone(ike.v1.chosen) ? "text-bad mono small" : "mono small"}>{ike.v1.chosen ? v1Text(ike.v1.chosen) : <Dash />}</dd>
              <dt>Weakest it takes</dt>
              <dd className={ike.v1.weak ? "text-bad mono small" : "muted"}>{ike.v1.weak ? v1Text(ike.v1.weak) : "None of the broken transforms"}</dd>
            </dl>
          ) : ike.v1 ? (
            <p className="muted">It answers IKEv1, but chose nothing from NerdPoll&apos;s offer.</p>
          ) : (
            <p className="text-ok">It did not answer IKEv1.</p>
          )}
          {ike.versions.includes("IKEv1") ? <p className="muted small gap-top-small">IKEv1 is deprecated (RFC 9395). Turn it off once every peer speaks IKEv2.</p> : null}
        </section>
      ) : null}

      {ike.notes.length ? (
        <section className="crypto-section">
          <h3>What else it said</h3>
          <ul className="crypto-sent">
            {ike.notes.map((note) => (
              <li key={note} className="small">
                {note}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

/** Everything a crypto scan found at one port: suites by version, groups, ALPN, and the chain. */
export function EndpointDetail({ endpointId, onClose }: { endpointId: number; onClose: () => void }) {
  const { data, error } = useLoad(() => get<{ endpoint: CryptoEndpoint & { chain: CryptoCertificate[] } }>(`/crypto/endpoints/${endpointId}`), [endpointId]);
  const endpoint = data?.endpoint;
  const trust = endpoint ? trustOf(endpoint) : null;
  return (
    <Modal title={endpoint ? `${place(endpoint.address, endpoint.port, endpoint.transport)} · ${endpoint.service}` : "Endpoint"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      {!endpoint ? (
        error ? null : <Empty>Loading the endpoint…</Empty>
      ) : (
        <div className="stack crypto-detail">
          <dl className="facts">
            <dt>Device</dt>
            <dd>{endpoint.device || endpoint.heldBy.length > 0 ? <HeldBy device={endpoint.device} heldBy={endpoint.heldBy} /> : <span className="muted">Not a known device</span>}</dd>
            <dt>Network</dt>
            <dd>{endpoint.networkName}</dd>
            {endpoint.tls && endpoint.servername ? (
              <>
                <dt>SNI name</dt>
                <dd className="mono small">{endpoint.servername}</dd>
              </>
            ) : null}
            <dt>Last seen</dt>
            <dd>
              <When at={endpoint.lastSeenAt} exact />
            </dd>
            {endpoint.starttls ? (
              <>
                <dt>{endpoint.starttls.protocol === "rdp" ? "TLS negotiation" : "STARTTLS"}</dt>
                <dd>
                  <StartTlsPill endpoint={endpoint} />
                </dd>
              </>
            ) : null}
            {(endpoint.tls && endpoint.transport === "udp") || endpoint.quic ? (
              <>
                <dt>Protocol</dt>
                <dd>
                  <UdpPill endpoint={endpoint} />
                </dd>
              </>
            ) : null}
            {endpoint.quic?.length ? (
              <>
                <dt>QUIC versions</dt>
                <dd>{endpoint.quic.map(quicLabel).join(", ")}</dd>
              </>
            ) : null}
            {endpoint.tls ? (
              <>
                <dt>Trust</dt>
                <dd>
                  <span className={pillClass(trust!.tone)}>{trust!.label}</span> <span className="muted small">{trust!.detail}</span>
                </dd>
                <dt>Handshakes</dt>
                <dd>
                  {endpoint.handshakes}
                  {endpoint.incomplete ? <span className="pill pill-warn gap-left">Incomplete: some handshakes got no answer</span> : null}
                </dd>
              </>
            ) : endpoint.ike ? (
              <>
                <dt>Protocol</dt>
                <dd>
                  <UdpPill endpoint={endpoint} />
                </dd>
              </>
            ) : endpoint.ssh ? (
              <>
                <dt>Protocol</dt>
                <dd>
                  <span className="pill pill-accent">SSH</span> <span className="mono small">{endpoint.sshSoftware}</span>
                </dd>
              </>
            ) : endpoint.starttls ? null : (
              <>
                <dt>TLS</dt>
                <dd className="muted">{endpoint.note || "Not TLS"}</dd>
              </>
            )}
          </dl>

          <StartTlsSection endpoint={endpoint} />

          {endpoint.ssh ? <SshSections endpoint={endpoint} /> : null}

          {endpoint.ike ? <IkeSections ike={endpoint.ike} /> : null}

          {endpoint.negotiated || endpoint.tlsVersions.length ? (
            <>
              <section className="crypto-section">
                <h3>Protocol versions</h3>
                <div className="crypto-version-grid">
                  {(endpoint.quic ? QUIC_TLS_VERSIONS : endpoint.transport === "udp" ? DTLS_VERSIONS : ALL_VERSIONS).map((version) => {
                    const on = endpoint.tlsVersions.includes(version);
                    return (
                      <div key={version} className={`crypto-version-tile${on ? ` on tone-${versionTone(version) || "plain"}` : ""}`}>
                        <strong>{versionLabel(version)}</strong>
                        <span>{on ? "Accepted" : "Refused"}</span>
                      </div>
                    );
                  })}
                </div>
                {endpoint.negotiated ? (
                  <p className="muted small">
                    A modern client gets {versionLabel(endpoint.negotiated.version)} with <span className="mono">{endpoint.negotiated.suite}</span>
                    {endpoint.negotiated.group ? (
                      <>
                        {" "}
                        over <strong>{endpoint.negotiated.group}</strong>
                      </>
                    ) : null}
                    .
                  </p>
                ) : (
                  <p className="muted small">
                    A modern client is refused. NerdPoll found these with ClientHellos it builds itself, which stop before any key exchange, so no
                    group was read.{endpoint.certificate ? "" : " It sent no certificate."}
                  </p>
                )}
              </section>

              {endpoint.negotiated ? (
              <section className="crypto-section">
                <h3>Key exchange groups ({endpoint.groups.length})</h3>
                {endpoint.groups.length ? (
                  <div className="chips">
                    {endpoint.groups.map((group) => (
                      <GroupChip key={group.name} group={group} negotiated={group.name === endpoint.negotiated?.group} />
                    ))}
                  </div>
                ) : (
                  <p className="muted">No group: the server takes only RSA key exchange.</p>
                )}
                {!endpoint.groups.some((group) => group.postQuantum) ? (
                  <p className="muted small gap-top-small">No post-quantum group: traffic recorded today could be decrypted by a future quantum computer.</p>
                ) : null}
              </section>
              ) : null}

              <section className="crypto-section">
                <h3>Cipher suites ({endpoint.suites.length})</h3>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Version</th>
                        <th>Suite</th>
                        <th>OpenSSL name</th>
                      </tr>
                    </thead>
                    <tbody>
                      {endpoint.suites.map((suite) => (
                        <tr key={`${suite.version} ${suite.standardName}`}>
                          <td>
                            <span className={pillClass(versionTone(suite.version))}>{versionLabel(suite.version)}</span>
                          </td>
                          <td className="mono small">
                            <SuiteName name={suite.standardName} />
                          </td>
                          <td className="mono small muted">{suite.name}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              {endpoint.negotiated ? (
              <section className="crypto-section">
                <h3>ALPN</h3>
                {endpoint.alpn.length ? (
                  <div className="chips">
                    {endpoint.alpn.map((protocol) => (
                      <span key={protocol} className="pill mono">
                        {protocol}
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="muted">{endpoint.starttls ? "Not offered after STARTTLS: this protocol does not use ALPN." : "The server picks no application protocol."}</p>
                )}
              </section>
              ) : null}
            </>
          ) : null}

          {data.endpoint.chain.length ? (
            <section className="crypto-section">
              <h3>Certificate chain ({data.endpoint.chain.length})</h3>
              <div className="crypto-chain">
                {data.endpoint.chain.map((cert, position) => (
                  <CertificateBlock key={`${cert.id}-${position}`} cert={cert} position={position} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
