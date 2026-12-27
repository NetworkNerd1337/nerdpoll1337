/**
 * A page color for the SVG NerdGram draws (#211). NerdGram paints the page into a PNG but leaves it out of an
 * SVG, and its default theme draws light lines and text for a dark page: on white they cannot be read. The page
 * is chosen by the ink the drawing uses, and added as a rectangle behind it, so every viewer shows it. Nothing
 * from the SVG goes into what is added but the four numbers of its viewBox.
 */

/** NerdGram's page for its default theme, Classic dark, and white for a theme with dark ink. */
export const DARK_PAGE = "#333333";
export const LIGHT_PAGE = "#ffffff";

const NAMED: Record<string, number> = { white: 1, lightgrey: 0.82, lightgray: 0.82, silver: 0.75, black: 0, grey: 0.5, gray: 0.5 };

/** How light a color is, 0 to 1, or null for one that says nothing (none, transparent, a variable). */
export function lightness(color: string): number | null {
  const value = color.trim().toLowerCase();
  if (Object.hasOwn(NAMED, value)) return NAMED[value]!;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value)?.[1];
  const parts = hex
    ? (hex.length === 3 ? [...hex].map((digit) => digit + digit) : hex.match(/../g)!).map((pair) => Number.parseInt(pair, 16))
    : /^rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/.exec(value)?.slice(1).map(Number);
  if (!parts) return null;
  return (0.2126 * parts[0]! + 0.7152 * parts[1]! + 0.0722 * parts[2]!) / 255;
}

const ROOT = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i;

/** The colors the lines, then the text, are drawn in: attributes since NerdGram 3.5, its style sheet before. */
function inks(svg: string): string[] {
  const found = [
    /<g\b[^>]*\bclass="edgePaths"[^>]*\bstroke="([^"]+)"/i.exec(svg)?.[1],
    /\.flowchart-link\s*\{[^}]*\bstroke:\s*([^;}]+)/i.exec(svg)?.[1],
    /<style>\s*#[\w-]+\s*\{[^}]*\bfill:\s*([^;}]+)/i.exec(svg)?.[1],
    /<g\b[^>]*\bfill="([^"]+)"/i.exec(svg)?.[1],
  ];
  return found.filter((color): color is string => color !== undefined);
}

/** The SVG with a page behind the drawing, or as it was when it has no viewBox to fill. */
export function withPage(svg: string): string {
  const root = ROOT.exec(svg);
  const box = root && /\bviewBox\s*=\s*["']\s*(-?[\d.]+)[\s,]+(-?[\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(root[0]);
  if (!root || !box || root[0].endsWith("/>")) return svg;
  const ink = inks(svg)
    .map(lightness)
    .find((value) => value !== null);
  const page = ink !== undefined && ink !== null && ink > 0.5 ? DARK_PAGE : LIGHT_PAGE;
  const at = root.index + root[0].length;
  return `${svg.slice(0, at)}<rect x="${box[1]}" y="${box[2]}" width="${box[3]}" height="${box[4]}" fill="${page}"/>${svg.slice(at)}`;
}
