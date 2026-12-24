/**
 * A line diff of two configurations (#134), for the Configuration card's side-by-side view: Myers' O(ND)
 * algorithm, so two backups that differ in a few lines cost little whatever their length. Past MAX_EDITS
 * edits it stops and says the two are too different to show line by line.
 */

export type DiffLine = { kind: "same" | "removed" | "added"; from: number | null; to: number | null; text: string };
export type DiffHunk = { fromStart: number; toStart: number; lines: DiffLine[] };
export type ConfigDiff = { added: number; removed: number; hunks: DiffHunk[]; tooDifferent: boolean };

/** The most lines added and removed a diff works out. */
export const MAX_EDITS = 2000;
/** Unchanged lines shown around each change. */
export const CONTEXT = 3;

/** Each line of a and b as same, removed, or added, in order; null past MAX_EDITS. */
export function diffLines(a: string[], b: string[], maxEdits = MAX_EDITS): DiffLine[] | null {
  // Lines both ends share are taken off first: most of two backups is.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const x0 = a.slice(start, endA);
  const y0 = b.slice(start, endB);
  const n = x0.length;
  const m = y0.length;
  const max = Math.min(n + m, maxEdits);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  // Each step keeps only the diagonals it can reach (-d-1 to d+1), so the trace grows as d², not d × (n + m).
  const trace: Int32Array[] = [];
  const at = (d: number, k: number) => trace[d]?.[k + d + 1] ?? 0;
  let found = n === 0 && m === 0;
  for (let d = 0; d <= max && !found; d += 1) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0)) ? (v[offset + k + 1] ?? 0) : (v[offset + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && x0[x] === y0[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  if (!found) return null;
  // Walk the trace back from the end to recover the edits.
  const middle: DiffLine[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0 && (x > 0 || y > 0); d -= 1) {
    const k = x - y;
    const prevK = k === -d || (k !== d && at(d, k - 1) < at(d, k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : at(d, prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      middle.push({ kind: "same", from: start + x + 1, to: start + y + 1, text: x0[x] ?? "" });
    }
    if (d === 0) break;
    if (x === prevX) {
      y -= 1;
      middle.push({ kind: "added", from: null, to: start + y + 1, text: y0[y] ?? "" });
    } else {
      x -= 1;
      middle.push({ kind: "removed", from: start + x + 1, to: null, text: x0[x] ?? "" });
    }
  }
  middle.reverse();
  const head = a.slice(0, start).map((text, i): DiffLine => ({ kind: "same", from: i + 1, to: i + 1, text }));
  const tail = a.slice(endA).map((text, i): DiffLine => ({ kind: "same", from: endA + i + 1, to: endB + i + 1, text }));
  // A removed line and the added line that replaces it read best side by side: removals first, then additions.
  return [...head, ...ordered(middle), ...tail];
}

/** Within each run of changes, the removed lines before the added ones. */
function ordered(lines: DiffLine[]): DiffLine[] {
  const out: DiffLine[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    out.push(...removed, ...added);
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === "removed") removed.push(line);
    else if (line.kind === "added") added.push(line);
    else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out;
}

const splitLines = (text: string) => (text === "" ? [] : text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n"));

/** The changes from one configuration to another, in hunks with CONTEXT lines around each. */
export function diffConfigs(from: string, to: string, context = CONTEXT): ConfigDiff {
  const lines = diffLines(splitLines(from), splitLines(to));
  if (!lines) return { added: 0, removed: 0, hunks: [], tooDifferent: true };
  const added = lines.filter((line) => line.kind === "added").length;
  const removed = lines.filter((line) => line.kind === "removed").length;
  const hunks: DiffHunk[] = [];
  const keep = new Uint8Array(lines.length);
  lines.forEach((line, i) => {
    if (line.kind === "same") return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j += 1) keep[j] = 1;
  });
  let current: DiffHunk | null = null;
  // Lines of each side before this one, so a hunk knows where it starts.
  let fromLine = 0;
  let toLine = 0;
  lines.forEach((line, i) => {
    if (!keep[i]) current = null;
    else {
      if (!current) {
        current = { fromStart: fromLine + 1, toStart: toLine + 1, lines: [] };
        hunks.push(current);
      }
      current.lines.push(line);
    }
    if (line.kind !== "added") fromLine += 1;
    if (line.kind !== "removed") toLine += 1;
  });
  return { added, removed, hunks, tooDifferent: false };
}

/** How many lines one configuration adds and removes from another; null when too different to count. */
export function lineChanges(from: string, to: string): { added: number; removed: number } | null {
  const diff = diffConfigs(from, to, 0);
  return diff.tooDifferent ? null : { added: diff.added, removed: diff.removed };
}
