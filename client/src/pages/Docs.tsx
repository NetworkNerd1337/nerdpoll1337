import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { Navigate, NavigationType, useLocation, useNavigationType, useParams } from "react-router-dom";
import { AboutButton } from "../components/About";
import { Brand } from "../components/Brand";
import { DocMarkdown } from "../components/DocMarkdown";
import { DocsButton } from "../components/DocsButton";
import { Banner, Empty } from "../components/ui";
import { get } from "../lib/api";
import { loadedGuide, loadGuide } from "../lib/docs";
import { guideHref, PAGE_DOCS } from "../lib/docsLinks";
import { useLoad } from "../lib/useLoad";

/** The docs tab (#243), as in NerdGram: a guide that ships with this version, with the brand above it and no menu. */
export function DocsPage() {
  const path = useParams()["*"] ?? "";
  if (!path) return <Navigate to={guideHref(PAGE_DOCS.dashboard)} replace />;
  return <Guide key={path} path={path} />;
}

function Guide({ path }: { path: string }) {
  const guide = useLoad(() => loadGuide(path), [path]);
  const about = useLoad(() => get<{ version: string; codename: string }>("/about"), []);
  const markdown = guide.data ?? loadedGuide(path);
  const version = about.data?.version ?? "";
  const article = useRef<HTMLElement>(null);
  usePlace(article, markdown !== undefined);
  useEffect(() => {
    const before = document.title;
    document.title = "Docs · NerdPoll1337";
    return () => {
      document.title = before;
    };
  }, []);
  return (
    <div className="docs-page">
      <header className="docs-top">
        <Brand to="/dashboard" />
        <h1>Docs</h1>
        <AboutButton />
        <DocsButton page="dashboard" />
      </header>
      <p className="docs-version">{version ? `Docs for v${version}${about.data?.codename ? ` ${about.data.codename}` : ""}` : "Docs for this version"}</p>
      <main className="docs-guide" id="main">
        <Banner>{guide.error}</Banner>
        {markdown === undefined ? (
          guide.error ? null : <Empty>Loading the guide…</Empty>
        ) : (
          <article ref={article}>
            <DocMarkdown markdown={markdown} path={path} version={version} />
          </article>
        )}
      </main>
    </div>
  );
}

/**
 * Where a guide stands on the screen: at the section the address names, or at its top. After Back and Forward the browser
 * puts it where the reader left it. Screenshots above the section load late and would move it, so it is put back until the reader moves.
 */
function usePlace(article: RefObject<HTMLElement | null>, ready: boolean) {
  const { hash, key } = useLocation();
  const kind = useNavigationType();
  useLayoutEffect(() => {
    // "default" is the tab's first page: opened, or loaded again.
    if (!ready || (kind === NavigationType.Pop && key !== "default")) return;
    const target = hash ? document.getElementById(decode(hash.slice(1))) : null;
    if (!target) {
      if (key !== "default") window.scrollTo(0, 0);
      return;
    }
    const place = () => target.scrollIntoView({ block: "start" });
    place();
    target.focus({ preventScroll: true });
    const until = new AbortController();
    const stop = () => until.abort();
    for (const move of ["wheel", "touchstart", "pointerdown", "keydown"]) window.addEventListener(move, stop, { signal: until.signal, passive: true });
    for (const image of article.current?.querySelectorAll("img") ?? []) if (!image.complete) image.addEventListener("load", place, { signal: until.signal });
    return stop;
  }, [article, ready, hash, key, kind]);
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
