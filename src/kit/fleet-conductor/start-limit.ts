// AGAIN-NEEDS-A-CAUSE — a goal that already ran `max` times today starts once more only after someone named its cause; one that ran out of time
// twice is cut into pieces instead of being tried whole.
//
// S: 12-24 63 goals started more than three times in a day, 115 starts, each a paid body; 26 goals ran out of time two or more times.
// C: every failure class brings the goal back on its own, so nobody looks at it. Q: when does a goal stop going out again?
// A: the starts that said something about the goal are counted here. A lost server, a new build or an answer «main is green» is not one.
// 세 얼굴: 관측 = the `again-cause` hold with its goals / 판단 근거 = fleet-conductor.yaml placement.again /
//          수복과 인계 = RUN-DOCTOR reads the held goal (doctor-triage.ts) and its line lets it go; without one the day's window does.
import { FINE, UNNAMED } from './failure-causes.js';
import type { GoalOutcome } from './execution-yield.js';

export interface AgainPolicy { readonly max: number; readonly windowHours: number; readonly timeMax: number; readonly freeClasses: readonly string[]; readonly freeCauses: readonly string[]; readonly timeCauses: readonly string[] }
export interface Starts { /** counted starts, oldest first */ readonly rows: readonly { readonly at: number; readonly cause: string }[]; readonly outOfTime: number }
type Batch = { readonly at: string; readonly finishedAt?: string; readonly outcomes?: readonly GoalOutcome[] };

/** The ended starts of the window that count against each goal. A start with no outcome says nothing and is not counted. */
export function countedStarts(batches: Readonly<Record<string, Batch>>, p: AgainPolicy, now: number): Map<string, Starts> {
  const out = new Map<string, { rows: { at: number; cause: string }[]; outOfTime: number }>();
  for (const b of Object.values(batches)) {
    if (!(now - Date.parse(b.at) <= p.windowHours * 3_600_000)) continue; // hours → ms
    for (const o of b.outcomes ?? []) {
      const cause = o.cause ?? UNNAMED;
      if (FINE.includes(o.class) || p.freeClasses.includes(o.class) || p.freeCauses.includes(cause)) continue;
      const s = out.get(o.goal) ?? { rows: [], outOfTime: 0 };
      s.rows.push({ at: Date.parse(b.finishedAt ?? b.at), cause }); if (p.timeCauses.includes(cause)) s.outOfTime++;
      out.set(o.goal, s);
    }
  }
  for (const s of out.values()) s.rows.sort((a, b) => a.at - b.at);
  return out;
}

/** Someone named the cause after the last counted start. «unnamed» names nothing, and neither does a cause that is not the goal's own. */
const causeSaid = (doctored: readonly { readonly at: string; readonly cause: string }[] | undefined, since: number, p: AgainPolicy): boolean =>
  (doctored ?? []).some(x => Date.parse(x.at) >= since && !!x.cause.trim() && x.cause !== UNNAMED && !p.freeCauses.includes(x.cause));

/** `cut` comes first: out of time says that the whole goal is too big, so its cause is known. A goal already sent to be cut goes until that start ended;
 *  one that `cannotCut` is counted like any other. */
export function againVerdict(g: { readonly doctored?: readonly { readonly at: string; readonly cause: string }[]; readonly splitTried?: string }, s: Starts | undefined, p: AgainPolicy, cannotCut = false): 'go' | 'cut' | 'cause' {
  if (!s) return 'go';
  const last = s.rows.at(-1)!.at;
  if (Date.parse(g.splitTried ?? '') >= last) return 'go';
  if (s.outOfTime >= p.timeMax && !g.splitTried && !cannotCut) return 'cut';
  return s.rows.length >= p.max && !causeSaid(g.doctored, last, p) ? 'cause' : 'go';
}
