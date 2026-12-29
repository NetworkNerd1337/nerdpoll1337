import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { guideHref, PAGE_DOCS, type DocsPage } from "../lib/docsLinks";

/** The Docs button of a page's head, the same as NerdGram's: this page's guide, in a new tab, so the page stays where it is. */
export function DocsButton({ page }: { page: DocsPage }) {
  return (
    <Link className="docs-button" to={guideHref(PAGE_DOCS[page])} target="_blank" rel="noopener" aria-label="Docs" title="Docs">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M6 4h9l3 3v13H6z" />
        <path d="M15 4v3h3" />
        <path d="M9 12h6" />
        <path d="M9 16h6" />
      </svg>
      <span className="docs-button-label">Docs</span>
    </Link>
  );
}

/** A link in the interface's own text to a guide, in a new tab. `to` is the guide's path in the repository. */
export function GuideLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={guideHref(to)} target="_blank" rel="noopener">
      {children}
    </Link>
  );
}
