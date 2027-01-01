import type { LandReceipt, TrainPorts } from './body.js';
import { FAST_CHECKS } from './fast-lane.js';
import type { Car } from './plan.js';

/** LAND-SYSTEM-SHARE: one writer per PR while the hand line is still open. Both lines read the same ledger value.
 *  SYSTEM-FIRST-HAND-ONLY-AFTER-A-SET-TIME: a PR number says nothing about the PR. Any share above 0 means the system may take
 *  every PR it is otherwise allowed to land, including numbers that end in 99 and 01 alike. 0 is the switch that turns system
 *  landing off. The key stays `land-train.yaml#system_share_pct`: the check servers follow that value and are not changed here. */
export const SHARE_KEY = 'land-train.yaml#system_share_pct';
export const systemOwns = (pr: number, sharePct: number): boolean => Number.isSafeInteger(pr) && pr > 0 && Number.isFinite(sharePct) && sharePct > 0;

/** SYSTEM-LANDS-NAMED-KINDS: inside its share the system lands only the kinds of change named in `land-train.yaml#system_lands.named`.
 *  What is not named waits for a person, so a rule the system does not know yet is never skipped in silence. */
export interface SystemLands { kinds: [name: string, path: RegExp][]; named: readonly string[]; /** SYSTEM-LANDS-LEFT: how many more PRs the system may land */ left: number;
  /** SYSTEM-LANDINGS-RUN-LOW: the owner of landing is told when less than this percent of a count is left, and at none. 0 = never */ warnLeftPct?: number;
  /** HAND-BACK: minutes after which a PR the hand line has ready is its own again */ handBackMin?: number;
  /** READ-HEAD-LANDS-BY-SYSTEM: a head DIRECTOR read lands, except with a file one of these names */ read?: { keeps: readonly RegExp[] };
  /** REVIEWED-PATHS-LAND-BY-SYSTEM: product files on a review-first path that need the review of this head and no person, except a file one of `keeps` names */
  reviewed?: { paths: RegExp; keeps: RegExp };
  /** FLEET-PRS-LAND-BY-THEMSELVES: the kinds a PR of the fleet may bring besides, and how many of those landings are left (`open` = how many were opened) */ fleet?: { kinds: readonly string[]; open: number; left: number }; }
/** The kinds of one PR. A file no kind claims is `other`. `less-tests` = a file of kind `tests` lost a line, and those files together check less now.
 *  LESS-TESTS-MEANS-FEWER-CHECKS: a lost line was enough before, so a line written anew with the same meaning waited for a person (12-24 07:27: three green
 *  repairs, no landing). `weaker` reads those files together: a check moved from one to another is not lost. Absent = a lost line is enough, as before. */
export function kindsOf(files: readonly { path: string; removed: string }[], kinds: SystemLands['kinds'], weaker: (paths: string[]) => boolean = () => true): string[] {
  const out = new Set<string>(), tests: string[] = []; let cut = false;
  for (const f of files) {
    const kind = kinds.find(([, path]) => path.test(f.path))?.[0] ?? 'other';
    out.add(kind);
    if (kind === 'tests') { tests.push(f.path); cut ||= f.removed !== '0'; }
  }
  if (cut && weaker(tests)) out.add('less-tests');
  return [...out].sort();
}

/** The only door from a passing check to a merge. A PR of the hand line gets a `train.shadow-verdict` row and is never landed. */
export async function landOwned(ports: Pick<TrainPorts, 'land' | 'ledger' | 'systemSharePct' | 'proofOnly' | 'headVerdict' | 'unnamedKinds' | 'landsLeft'>, ...args: Parameters<TrainPorts['land']>): Promise<Awaited<ReturnType<TrainPorts['land']>> & { shadow?: boolean; unproven?: boolean }> {
  const [car, receipt, , , drill] = args as [Car, LandReceipt, unknown, unknown, unknown];
  // LAND-VERDICT-ROW (#49852 landed on 12-22 while its row was RED: someone listed it as green): the caller's word is not evidence.
  const verdict = !drill && receipt.checks === FAST_CHECKS ? ports.headVerdict?.(car) ?? 'green' : 'green';
  if (verdict !== 'green') {
    ports.ledger({ event: 'train.verdict-refused', pr: car.pr, head: car.head, verdict });
    return { landed: false, held: true, unproven: true, detail: `cheap-check row for ${car.head.slice(0, 12)} is ${verdict}` };
  }
  const refuse = (why: string): Awaited<ReturnType<typeof landOwned>> => {
    if (why.startsWith(UNREAD_WHY)) return { landed: false, held: true, unproven: true, detail: why };
    const event = why.startsWith(LEFT_WHY) ? { event: 'train.none-left' } : why.startsWith(PERSON_WHY) ? { event: 'train.needs-person', kinds: why.slice(PERSON_WHY.length).split(' ') }
      : { event: 'train.shadow-verdict', main: receipt.main, commit: receipt.commit, checks: receipt.checks, verdict: 'green', sharePct: Number(/(\d+)%\)$/.exec(why)?.[1]) };
    ports.ledger({ ...event, pr: car.pr, head: car.head });
    return { landed: false, held: true, shadow: true, detail: why };
  };
  const proof = ports.proofOnly?.(car);
  if (proof) { ports.ledger({ event: 'train.proof-only', pr: car.pr, head: car.head, cell: proof.cell, reason: proof.reason }); return { landed: false, detail: proof.reason }; }
  const why = drill ? '' : notOurs(car, ports.systemSharePct?.(car) ?? 100, () => ports.unnamedKinds?.(car) ?? [], () => ports.landsLeft?.(car.pr, car) ?? true);
  if (why) return refuse(why);
  const landed = await ports.land(...args);
  // The values are read again under the merge lock, minutes later. The words of that reading say why the car waits.
  if (landed.detail.startsWith('proof only:')) return { ...landed, held: false };
  return judgedWhy(landed.detail) || landed.detail.startsWith(UNREAD_WHY) ? refuse(landed.detail) : landed;
}
/** Why the system may not land this PR now ('' = it may). `count` is asked last: under the merge lock it takes the landing · below 0 = the fleet's own count is used up. */
export function notOurs(car: Pick<Car, 'pr' | 'head'>, sharePct: number, kindsNow: () => string[] | 'unread', count: () => boolean | number): string {
  if (!systemOwns(car.pr, sharePct)) return `${SHADOW_WHY} (system share ${sharePct}%)`;
  const kinds = kindsNow();
  if (kinds === 'unread') return `${UNREAD_WHY}${car.head.slice(0, 12)} cannot be read`;
  if (kinds.length) return `${PERSON_WHY}${kinds.join(' ')}`;
  const left = Number(count());
  return left > 0 ? '' : left < 0 ? FLEET_LEFT_WHY : LEFT_WHY;
}
const UNREAD_WHY = 'the changed files of ';
export const SHADOW_WHY = 'shadow: the hand line lands this PR';
export const PERSON_WHY = 'person: the system may not land ';
/** The operator opened a counted number of landings and they are used up. */
export const LEFT_WHY = 'count: no landings are left for the system';
const FLEET_LEFT_WHY = `${LEFT_WHY} (fleet)`;
export const LEFT_KEY = 'land-train.yaml#system_lands.left';
export const FLEET_LEFT_KEY = 'land-train.yaml#system_lands.fleet.left';
/** Known train waits only. Unknown words and other cheap-check verdicts remain failures. */
export const waitingWhy = (why: string): boolean =>
  /^(?:busy-files|held|waits-its-turn)$/u.test(why) || /^cheap-check row for [0-9a-f]{7,40} is queued$/u.test(why);

/** The park reason of a head that passed its check and is not the system's to land. */
export const judgedWhy = (why: string): boolean => why.startsWith(SHADOW_WHY) || why.startsWith(PERSON_WHY) || why.startsWith(LEFT_WHY);
/** A judged head waits for a new head, for the share to reach it, for its kinds to be named, or for more landings. It is not measured again on every backoff. */
export const shadowWakes = (why: string, pr: number, sharePct: number, named: readonly string[] = [], left = 0, fleetLeft = 0): boolean =>
  why === FLEET_LEFT_WHY ? fleetLeft > 0 && sharePct > 0 :
  why.startsWith(LEFT_WHY) ? left > 0 && systemOwns(pr, sharePct) :
  why.startsWith(PERSON_WHY) ? why.slice(PERSON_WHY.length).split(' ').every(kind => named.includes(kind)) : why.startsWith(SHADOW_WHY) && systemOwns(pr, sharePct); // share above 0 reaches every number; 0 does not
