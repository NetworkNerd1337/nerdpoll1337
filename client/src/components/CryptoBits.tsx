import { Link } from "react-router-dom";
import { get } from "../lib/api";
import {
  expiryText,
  expiryTone,
  keyText,
  keyTone,
  pillClass,
  place,
  sanText,
  signatureText,
  signatureTone,
  trustOf,
  versionLabel,
  versionTone,
  TLS_VERSIONS,
} from "../lib/crypto";
import { dateTime } from "../lib/format";
import type { CryptoCertificate, CryptoEndpoint, TlsGroup } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, Empty, Modal, When } from "./ui";

/** The TLS versions an endpoint takes, newest first, each coloured by how it reads today. */
export function VersionChips({ versions }: { versions: string[] }) {
  if (versions.length === 0) return <span className="muted">—</span>;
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

/** A key exchange group; a post-quantum one is marked in words and colour. */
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
  if (trust.label === "—") return <span className="muted">—</span>;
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
  if (!cert) return trust ? <div className="crypto-cert-cell">{trust}</div> : <span className="muted">—</span>;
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

/** What a modern client gets: version, suite, and group. */
export function NegotiatedCell({ endpoint }: { endpoint: CryptoEndpoint }) {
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
        <a className="btn btn-small" href={`/api/crypto/certificates/${cert.id}/pem`} download>
          Download PEM
        </a>
      </header>
      <dl className="facts">
        <dt>Subject</dt>
        <dd className="mono small">{cert.subject || "—"}</dd>
        {cert.sans.length ? (
          <>
            <dt>Names</dt>
            <dd className="mono small">{cert.sans.map(sanText).join(", ")}</dd>
          </>
        ) : null}
        <dt>Issuer</dt>
        <dd className="mono small">{cert.issuer || "—"}</dd>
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
          {!cert.selfSigned && !cert.isCa ? <span className="muted">—</span> : null}
        </dd>
      </dl>
    </article>
  );
}

/** Everything a crypto scan found at one port: suites by version, groups, ALPN, and the chain. */
export function EndpointDetail({ endpointId, onClose }: { endpointId: number; onClose: () => void }) {
  const { data, error } = useLoad(() => get<{ endpoint: CryptoEndpoint & { chain: CryptoCertificate[] } }>(`/crypto/endpoints/${endpointId}`), [endpointId]);
  const endpoint = data?.endpoint;
  const trust = endpoint ? trustOf(endpoint) : null;
  return (
    <Modal title={endpoint ? `${place(endpoint.address, endpoint.port)} · ${endpoint.service}` : "Endpoint"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      {!endpoint ? (
        error ? null : <Empty>Loading the endpoint…</Empty>
      ) : (
        <div className="stack crypto-detail">
          <dl className="facts">
            <dt>Device</dt>
            <dd>{endpoint.device ? <Link to={`/devices/${endpoint.device.id}`}>{endpoint.device.name}</Link> : <span className="muted">Not a known device</span>}</dd>
            <dt>Network</dt>
            <dd>{endpoint.networkName}</dd>
            {endpoint.servername ? (
              <>
                <dt>SNI name</dt>
                <dd className="mono small">{endpoint.servername}</dd>
              </>
            ) : null}
            <dt>Last seen</dt>
            <dd>
              <When at={endpoint.lastSeenAt} exact />
            </dd>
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
            ) : (
              <>
                <dt>TLS</dt>
                <dd className="muted">{endpoint.note || "Not TLS"}</dd>
              </>
            )}
          </dl>

          {endpoint.negotiated ? (
            <>
              <section className="crypto-section">
                <h3>Protocol versions</h3>
                <div className="crypto-version-grid">
                  {TLS_VERSIONS.map((version) => {
                    const on = endpoint.tlsVersions.includes(version);
                    return (
                      <div key={version} className={`crypto-version-tile${on ? ` on tone-${versionTone(version) || "plain"}` : ""}`}>
                        <strong>{versionLabel(version)}</strong>
                        <span>{on ? "Accepted" : "Refused"}</span>
                      </div>
                    );
                  })}
                </div>
                <p className="muted small">
                  A modern client gets {versionLabel(endpoint.negotiated.version)} with <span className="mono">{endpoint.negotiated.suite}</span>
                  {endpoint.negotiated.group ? (
                    <>
                      {" "}
                      over <strong>{endpoint.negotiated.group}</strong>
                    </>
                  ) : null}
                  . SSL 3.0 cannot be tested yet.
                </p>
              </section>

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
                  <p className="muted">The server picks no application protocol.</p>
                )}
              </section>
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
