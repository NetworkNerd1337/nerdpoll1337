/** Sorting names: a collator made once compares many times faster than `localeCompare`, and an inventory has thousands. */
const numeric = new Intl.Collator(undefined, { numeric: true });
const plain = new Intl.Collator();

/** `port 9` before `port 10`, `TLS 1.2` before `TLS 1.3`. */
export const byNumber = (a: string, b: string): number => numeric.compare(a, b);
export const byName = (a: string, b: string): number => plain.compare(a, b);
