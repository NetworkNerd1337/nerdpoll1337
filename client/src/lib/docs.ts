// The guides that ship with NerdPoll (#243): the repository's own Markdown and screenshots, built into the interface,
// so they are those of the version that runs and need no internet. Each guide is a file of its own, loaded when it is opened.

const guides = import.meta.glob<string>(["../../../docs/*.md", "../../../README.md", "../../../CHANGELOG.md", "../../../SECURITY.md"], { query: "?raw", import: "default" });
const images = import.meta.glob<string>("../../../docs/images/*.png", { query: "?url", import: "default", eager: true });

const ROOT = "../../../";
const REPOSITORY = "https://github.com/NetworkNerd1337/nerdpoll1337/blob";

/** How each guide is loaded, by its path in the repository. A Map: a path from the address bar finds a guide or nothing. */
const loaders = new Map(Object.entries(guides).map(([path, load]) => [path.slice(ROOT.length), load]));

/** Every guide, by its path in the repository. */
export const GUIDES: string[] = [...loaders.keys()];

const loaded = new Map<string, string>();

/** A guide's Markdown when it was opened before, so Back shows it at once, where the reader left it. */
export const loadedGuide = (path: string): string | undefined => loaded.get(path);

export async function loadGuide(path: string): Promise<string> {
  const load = loaders.get(path);
  if (!load) throw new Error("That page is not in the guides that ship with NerdPoll.");
  const text = await load();
  loaded.set(path, text);
  return text;
}

export type DocTarget =
  /** Another guide, or a section of one. */
  | { kind: "guide"; path: string; hash: string }
  | { kind: "image"; src: string }
  /** A web address, or a file of the repository that does not ship. */
  | { kind: "outside"; href: string }
  | { kind: "none" };

/** What a link or an image in a guide points at. Only a guide, a screenshot, and a web address count. */
export function resolveTarget(from: string, href: string, version = ""): DocTarget {
  if (/^https?:\/\/[^/]/i.test(href)) return { kind: "outside", href };
  // Any other scheme, `javascript:` and `data:` among them, and an address of another host.
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || /^[\\/]/.test(href)) return { kind: "none" };
  const [path = "", hash = ""] = href.split("#", 2);
  if (!path) return { kind: "guide", path: from, hash };
  const parts = from.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!parts.length) return { kind: "none" };
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  const target = parts.join("/");
  if (loaders.has(target)) return { kind: "guide", path: target, hash };
  const image = Object.hasOwn(images, ROOT + target) ? images[ROOT + target] : undefined;
  if (image) return { kind: "image", src: image };
  return { kind: "outside", href: `${REPOSITORY}/${version ? `v${version}` : "main"}/${parts.map(encodeURIComponent).join("/")}` };
}
