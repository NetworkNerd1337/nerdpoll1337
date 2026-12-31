/** What the About pop-up (#325) says and links to. The version, the code name, and the rest come from GET /api/about. */

export const ABOUT_LINKS = {
  site: "https://ryanthomashuff.com",
  author: "https://github.com/NetworkNerd1337",
  repository: "https://github.com/NetworkNerd1337/nerdpoll1337",
  releases: "https://github.com/NetworkNerd1337/nerdpoll1337/releases",
  issues: "https://github.com/NetworkNerd1337/nerdpoll1337/issues",
  license: "https://github.com/NetworkNerd1337/nerdpoll1337/blob/main/LICENSE",
};

/** The answer of GET /api/about. */
export interface About {
  version: string;
  /** Empty when the release has none. */
  codename: string;
  commit: string;
  install: "docker" | "node";
}

export const INSTALL_NAMES: Record<About["install"], string> = { docker: "Docker", node: "Node.js" };

// Vite writes the installed package's version here (vite.config.ts), so nobody types it. Empty without the package.
declare const NERDPOLL_THREE_VERSION: string;

/** The three.js in this build, with the page of its release: 0.180.0 is tagged r180. Null when the build has none. */
export function bundledThree(version = NERDPOLL_THREE_VERSION): { version: string; url: string } | null {
  const minor = /^0\.(\d+)\.\d+$/.exec(version)?.[1];
  return minor ? { version, url: `https://github.com/mrdoob/three.js/releases/tag/r${minor}` } : null;
}
