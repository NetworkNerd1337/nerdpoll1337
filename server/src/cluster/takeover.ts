/**
 * Whether the HA master takes the master's place by itself (#165). Kept apart
 * from the service, so every case can be tested.
 *
 * Two machines alone cannot tell a master that is gone from a broken line
 * between them. The slaves can: each tells the HA master whether it still
 * reaches the master. One that does is enough to wait, and at least one must
 * agree that the master is gone. A cluster of two masters and no slave has
 * only the silence to go by.
 */
export type Verdict = {
  take: boolean;
  /** What it waits for, in words for the Cluster page. Empty while the master answers. */
  note: string;
  /** Seconds until it takes over, when only the time is left. */
  inSeconds: number | null;
};

export type TakeoverFacts = {
  master: string;
  /** The administrator lets it take over by itself. */
  auto: boolean;
  /** When the master last answered; null when it never did since this node started. */
  heardAt: number | null;
  /** When the copy last had every change. */
  inStepAt: number | null;
  /** The slaves that answer here and still reach the master, and how many say they do not. */
  reach: string[];
  agree: number;
  /** The slaves that answered either master shortly before the silence. */
  voters: number;
  takeoverMs: number;
  now: number;
};

/** A copy last in step this long before the silence is near enough. */
const NEAR_MS = 60_000;

export function takeoverVerdict(facts: TakeoverFacts): Verdict {
  const { master } = facts;
  const wait = (note: string, inSeconds: number | null = null): Verdict => ({ take: false, note, inSeconds });
  if (facts.heardAt === null) return wait(`This node has not reached ${master} since it started, so it does not take over by itself.`);
  if (!facts.auto) return wait("Automatic takeover is off.");
  if (facts.inStepAt === null || facts.heardAt - facts.inStepAt > NEAR_MS) return wait(`The copy was not up to date when ${master} went silent, so this node does not take over by itself.`);
  if (facts.reach.length > 0) {
    const names = facts.reach.length > 3 ? `${facts.reach.length} slaves` : facts.reach.join(", ");
    return wait(`${names} still reach${facts.reach.length === 1 ? "es" : ""} ${master}, so only the way between the masters is broken.`);
  }
  if (facts.voters > 0 && facts.agree === 0) return wait(`No slave says that ${master} is gone, so the fault may be on this node's side.`);
  const left = facts.takeoverMs - (facts.now - facts.heardAt);
  if (left > 0) return wait(`${master} does not answer.`, Math.ceil(left / 1000));
  return { take: true, note: "", inSeconds: null };
}
