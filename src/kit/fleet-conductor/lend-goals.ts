// GOALS-GO-TO-THE-CAPTAIN — ordinary goals of the fleet as work for a captain. S: ./lend-chunk.ts lends chunks, keeps ordinary bodies off their goals and gives
// back what is left. C: only the measuring of cells was ever lent, so the captain had no real work but trials. Q: how do real goals get a captain without a
// second gate, and how is a worse road left again? A: one goal is one piece and one chunk. The lane is as wide as its own results allow, against the ordinary road.
// Observe = chunk rows with `lane: goals` · judge = laneWidth · recover = what the captain did not finish goes back to the ordinary placement with its commit.
import { parseEnvelope, type WorkEnvelope } from '../grid/envelope.js';
import type { GoalRow, Ledger } from './graph-nodes.js';
import { chunkRows, type ChunkRow, type GoalLanePolicy } from './lend-policy.js';

const DAY = 86_400_000;
const inDay = (at: string | undefined, now: number): boolean => { const t = Date.parse(at ?? ''); return Number.isFinite(t) && t <= now && now - t < DAY; };
const ends = (l: Pick<Ledger, 'chunks'>, now: number): ChunkRow[] => chunkRows(l).filter(r => r.lane === 'goals' && r.end && !r.end.noPlace && inDay(r.end.at, now)).sort((a, b) => a.end!.at.localeCompare(b.end!.at));
export const goodEnd = (r: ChunkRow): boolean => r.end!.green + r.end!.read >= r.end!.pieces;

/** How many goals may have a captain now. Each full sample that is not worse than the ordinary road doubles it; a worse one gives new goals to the ordinary
 *  road until that sample is a day old, and then it begins again. One goal of a sample is no difference. */
export function laneWidth(l: Pick<Ledger, 'chunks' | 'goals'>, p: GoalLanePolicy, now: number): { readonly width: number; readonly why: string } {
  if (p.atOnce < 1) return { width: 0, why: 'grid.lend.goals.at_once is 0' };
  const mine = ends(l, now), had = new Set(chunkRows(l).filter(r => r.lane === 'goals').flatMap(r => Object.keys(r.goals)));
  const other = Object.values(l.goals).filter(g => g.kind === 'implement' && !had.has(g.id) && inDay(g.progressAt ?? g.at, now)), done = other.filter(g => g.status === 'done').length, bad = other.filter(g => ['failed', 'card', 'carded'].includes(g.status)).length;
  const usual = done + bad ? done / (done + bad) : 0;
  let width = Math.min(p.atOnce, p.most);
  for (let i = 0; i + p.sample <= mine.length; i += p.sample) {
    const good = mine.slice(i, i + p.sample).filter(goodEnd).length;
    if (good + 1 < usual * p.sample) return { width: 0, why: `${good} of ${p.sample} goals came to a result with a captain, ${Math.round(usual * 100)} of 100 on the ordinary road` };
    width = Math.min(width * 2, p.most);
  }
  return { width, why: `${mine.filter(goodEnd).length} of ${mine.length} goals came to a result with a captain in a day` };
}

const FREE = new Set(['host-room']);   // it only waits for a place. Every other reason is a decision of the placement, and it stays
/** The goal as one piece of work, or why it stays on the ordinary road. */
export function pieceOf(g: GoalRow, p: GoalLanePolicy): WorkEnvelope | string {
  if (g.kind !== 'implement' || g.status !== 'verified' || g.route !== 'goal') return 'it is no waiting goal of the product';
  if (g.wait && !FREE.has(g.wait.code)) return `it waits: ${g.wait.code}`;
  if (g.attempts || g.goesOn || g.pr || g.captainHold || g.repairKey || g.terms?.commitOnly || g.terms?.measures || g.clockResume || g.sceneFollowup) return 'it has a history or terms of its own';
  if (!p.worlds.includes(g.world)) return `its world is ${g.world}`;
  const contract = g.contract; if (!contract?.core.length) return 'it has no contract';
  // The words that keep a goal here are looked for in the name, the text, the files it writes, and every condition with its proof. Its numbered steps tell an ordinary body to push and to open the pull request. A piece only commits; HQ does the rest.
  const whole = g.goal ?? g.title;
  const files = [...new Set([...(g.files ?? []), ...(g.split?.files ?? []), ...(/^Files:\s*(.+)$/mu.exec(whole)?.[1] ?? '').split(/,\s*/u)].map(f => f.trim()).filter(f => /^[\w@()[\]-][\w@()[\]./-]*\.\w+$/u.test(f) && !f.includes('..')))];
  const task = whole.split(/\n+(?:Steps:\s*\n+)?1\. `git fetch|\n## CONTRACT/u)[0]!.trim(), said = [g.id, g.title, g.done, task, ...files, ...contract.core.flatMap(c => [c.claim, c.proof.ref]), ...(contract.edges ?? []).flatMap(x => [x.case, x.proof.ref])].join('\n');
  if (contract.core.some(c => c.security4 !== 'none')) return 'it is about secrets, rights or deletion';
  const no = p.never.find(w => new RegExp(w, 'iu').test(said)); if (no) return `its words name «${no}»`;
  const shown = (r: { readonly kind: string; readonly ref: string }): string[] => ['sim', 'synthetic'].includes(r.kind) && /^[\w-]+\/[\w-]+$/u.test(r.ref) || r.kind === 'test' && /^[\w./-]+\.test\.[jt]sx?$/u.test(r.ref) ? [r.ref] : ['own'];
  const e = parseEnvelope({ schema: 'grid-envelope@1', kind: 'goal', verb: 'make', gives: 'code', do: task, write: files, inputs: [], skills: [], brain: 'code', limits: { minutes: p.minutes, gb: 4, tries: 2 },   // not-policy: the grid reads memory from measured bodies, this is the form's field
    done: [...contract.core.map(c => ({ id: c.id, text: c.claim, show: shown(c.proof) })), ...(contract.edges ?? []).map(x => ({ id: x.id, text: `${x.case}: ${x.expect === 'fixed' ? 'this change makes it right' : 'it stays as it is'}`, show: shown(x.proof) }))],
    result: 'Commits on the own branch, with the scene or the test of each condition. HQ opens the pull request.', never: ['Do not push and do not open a pull request.', 'No new gate, ledger or runner.'], ask: 'Say in the receipt what a person must decide.' });
  return e.ok ? e.envelope : e.errors.join('; ').slice(0, 300);
}
/** The next goal for a captain, in the order in which the placement would look at them. */
export function nextGoal(l: Pick<Ledger, 'goals'>, p: GoalLanePolicy, taken: ReadonlySet<string>): { readonly goal: string; readonly piece: WorkEnvelope } | string {
  const no = new Map<string, number>();
  for (const g of Object.values(l.goals).filter(x => x.kind === 'implement' && x.status === 'verified').sort((a, b) => a.priority.localeCompare(b.priority) || a.at.localeCompare(b.at))) {
    const piece = taken.has(g.id) ? 'a captain or a body had it' : pieceOf(g, p); if (typeof piece !== 'string') return { goal: g.id, piece };
    no.set(piece, (no.get(piece) ?? 0) + 1);
  }
  return no.size ? [...no].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([why, n]) => `${n}: ${why}`).join(' · ') : 'no goal waits';
}
