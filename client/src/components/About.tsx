import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ABOUT_LINKS, bundledThree, INSTALL_NAMES, type About } from "../lib/about";
import { get } from "../lib/api";
import { useLoad } from "../lib/useLoad";
import { BrandMark } from "./Brand";
import { GuideLink } from "./DocsButton";
import { Banner, Modal } from "./ui";

/** The About button of a page's head, the same as NerdGram's: what is running, and where the project is. */
export function AboutButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="docs-button" aria-label="About NerdPoll1337" title="About NerdPoll1337" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v6" />
          <path d="M12 7.5h.01" />
        </svg>
        <span className="docs-button-label">About</span>
      </button>
      {/* Outside the page's head, whose styles are not for a dialog. */}
      {open ? createPortal(<AboutDialog onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

function AboutDialog({ onClose }: { onClose: () => void }) {
  const about = useLoad(() => get<About>("/about"), []);
  return (
    <Modal title="About NerdPoll1337" onClose={onClose}>
      <Banner>{about.error}</Banner>
      <AboutBody about={about.data} />
      <div className="form-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/** NerdPoll asks no other host whether there is a newer version, so the releases are a link. */
export function AboutBody({ about, three = bundledThree() }: { about: About | undefined; three?: ReturnType<typeof bundledThree> }) {
  return (
    <div className="about">
      <div className="brand">
        <BrandMark />
      </div>
      <p className="muted">
        A polling engine for network engineers. It discovers the devices on your networks and reads your cloud accounts, then shares what it finds with NerdGram1337 and other tools.
      </p>
      <dl className="facts">
        <dt>Version</dt>
        <dd>{about ? `v${about.version}` : "…"}</dd>
        {about?.codename ? (
          <>
            <dt>Code name</dt>
            <dd>{about.codename}</dd>
          </>
        ) : null}
        {three ? (
          <>
            <dt>Three.js</dt>
            <dd>
              <Outside href={three.url}>Three.js {three.version}</Outside>
            </dd>
          </>
        ) : null}
        {about ? (
          <>
            <dt>Install</dt>
            <dd>{INSTALL_NAMES[about.install]}</dd>
          </>
        ) : null}
        {about?.commit ? (
          <>
            <dt>Commit</dt>
            <dd>
              <code>{about.commit}</code>
            </dd>
          </>
        ) : null}
      </dl>
      <p>
        <Outside href={ABOUT_LINKS.site}>Ryan Thomas Huff</Outside> (<Outside href={ABOUT_LINKS.author}>NetworkNerd1337</Outside>). <Outside href={ABOUT_LINKS.repository}>NerdPoll1337 on GitHub</Outside>
      </p>
      <p>
        <Outside href={ABOUT_LINKS.releases}>Releases</Outside> · <Outside href={ABOUT_LINKS.issues}>Report a bug or request a feature</Outside> · <GuideLink to="docs/README.md">Documentation</GuideLink>
      </p>
      <p>
        <Outside href={ABOUT_LINKS.license}>MIT + No Capture License (MITNC-1.1)</Outside> · © 2026 Ryan Thomas Huff · <Outside href={ABOUT_LINKS.site}>ryanthomashuff.com</Outside>
      </p>
    </div>
  );
}

function Outside({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}
