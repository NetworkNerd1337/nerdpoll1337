import { useEffect, useRef, useState } from "react";
import { getBlob, errorText } from "../lib/api";
import { lintSummary } from "../lib/nerdgram";
import type { DiagramLint, NerdGramDiagram } from "../lib/types";
import { Banner, DownloadIcon } from "./ui";

/**
 * What NerdGram's checks found in a diagram (#128): a pill per kind, then the first messages
 * with their lines, and how many more NerdGram shows.
 */
export function LintCell({ lint }: { lint: (DiagramLint & { checkedAt: string }) | null }) {
  if (!lint) return <span className="muted">Not checked yet</span>;
  if (lint.errors === 0 && lint.warnings === 0) return <span className="pill pill-ok">No problems</span>;
  const more = lint.errors + lint.warnings - lint.messages.length;
  return (
    <div className="lint-cell" aria-label={`NerdGram's checks: ${lintSummary(lint)}`}>
      <div className="lint-counts">
        {lint.errors ? <span className="pill pill-bad">{`${lint.errors} error${lint.errors === 1 ? "" : "s"}`}</span> : null}
        {lint.warnings ? <span className="pill pill-warn">{`${lint.warnings} warning${lint.warnings === 1 ? "" : "s"}`}</span> : null}
      </div>
      <ul className="lint-list">
        {lint.messages.map((item, index) => (
          <li key={index} className={`lint-${item.severity}`}>
            {item.line ? <span className="lint-line mono">Line {item.line}</span> : null}
            <span>{item.message}</span>
          </li>
        ))}
      </ul>
      {more > 0 ? <div className="muted">{`and ${more} more in NerdGram`}</div> : null}
    </div>
  );
}

/** The file name a picture is saved as: the diagram's own name. */
const pictureName = (path: string, format: "svg" | "png") => `${(path.split("/").pop() ?? "diagram").replace(/\.mmd$/i, "") || "diagram"}.${format}`;

/**
 * A diagram as NerdGram draws it (#128). The SVG comes from NerdGram, so it is not trusted: it is
 * shown only in an <img> from a blob: URL, never put into the page, so a script in it cannot run.
 */
export function DiagramPicture({ diagram, onClose }: { diagram: NerdGramDiagram; onClose: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<"" | "svg" | "png">("");
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let made: string | null = null;
    let live = true;
    setUrl(null);
    setError("");
    heading.current?.scrollIntoView?.({ block: "nearest" });
    getBlob(`/nerdgram/diagrams/${diagram.id}/picture?format=svg`)
      .then((blob) => {
        if (!live) return;
        made = URL.createObjectURL(new Blob([blob], { type: "image/svg+xml" }));
        setUrl(made);
      })
      .catch((reason: unknown) => {
        if (live) setError(errorText(reason));
      });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [diagram.id]);

  const save = async (format: "svg" | "png") => {
    setSaving(format);
    setError("");
    try {
      const blob = await getBlob(`/nerdgram/diagrams/${diagram.id}/picture?format=${format}`);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([blob], { type: format === "svg" ? "image/svg+xml" : "image/png" }));
      link.download = pictureName(diagram.path, format);
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving("");
    }
  };

  return (
    <section className="diagram-picture" aria-label={`${diagram.networkName} as NerdGram draws it`}>
      <div className="diagram-picture-head">
        <div>
          <h3 ref={heading}>{diagram.networkName} as NerdGram draws it</h3>
          <div className="mono small muted">{diagram.path}</div>
        </div>
        <div className="actions">
          <button type="button" className="btn btn-small btn-icon" onClick={() => void save("svg")} disabled={saving !== ""}>
            <DownloadIcon />
            {saving === "svg" ? "Saving…" : "Download SVG"}
          </button>
          <button type="button" className="btn btn-small btn-icon" onClick={() => void save("png")} disabled={saving !== ""}>
            <DownloadIcon />
            {saving === "png" ? "Saving…" : "Download PNG"}
          </button>
          <button type="button" className="btn btn-small" onClick={onClose}>
            Hide
          </button>
        </div>
      </div>
      <Banner>{error}</Banner>
      <div className="diagram-picture-frame">
        {url ? <img src={url} alt={`${diagram.networkName}, as NerdGram draws it`} /> : error ? null : <div className="muted small">Asking NerdGram to draw it…</div>}
      </div>
      <p className="muted small">NerdPoll keeps a picture for up to 10 minutes, so an edit made in NerdGram since then may not show yet.</p>
    </section>
  );
}
