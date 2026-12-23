// COUNCIL-REPLAY: run a council's decision on meetings that already happened and grade it against what was true then. Pure.
// A grade says whether the decision fitted the moment: the number it stood on was right, and the lever it named had something to do. It does
// not say the lever would have helped — a replay cannot change the past.

export interface Reading { readonly value: number | null; readonly at: string; readonly source: string }
export interface StageIn {
  readonly id: string; readonly owner: string; readonly lever: string; readonly target: number | null; readonly red?: boolean | null;
  readonly room?: number | null; readonly running?: number | null;
  readonly shown: Reading; readonly queue: Reading;
  /** The same moment read again by the repaired table. */
  readonly read?: { readonly value: number | null; readonly queue: number | null; readonly target: number | null; readonly red: boolean | null; readonly why?: string };
  /** What was so, counted from another ledger. Never shown to the decision. */
  readonly true?: Reading; readonly trueQueue?: Reading;
}
export interface LeverRow { readonly lever: string; readonly at: string; readonly result: 'pulled' | 'failed'; readonly why: string }
export interface Meeting { readonly at: string; readonly stages: readonly StageIn[]; readonly levers: readonly LeverRow[]; readonly context?: unknown;
  /** What the council ordered then, and what the levers answered before the next meeting. Never shown to the decision. */
  readonly ordered?: readonly { readonly stage: string; readonly lever: string }[]; readonly after?: readonly LeverRow[] }
export interface Decision { readonly stage: string; readonly choice: 'act' | 'unknown' | 'none'; readonly lever?: string; readonly cause: string;
  readonly expected?: string; readonly checkAt?: string; readonly undo?: string;
  /** the number and target the decision stood on */
  readonly on: number | null; readonly target: number | null }
export type Decide = (m: Meeting) => Decision[];

export interface CouncilLever { readonly id: string; readonly stage: string; readonly use_when: string; readonly undo: string }
export interface LeverPolicy { readonly bar_h: number; readonly check_min: number; readonly levers: readonly CouncilLever[] }

const HOUR = 3_600_000; // not-policy: unit conversion
const near = (read: number, real: number) => Math.abs(read - real) <= 0.1 * real; // not-policy: the 10% the accuracy table uses
/** The levers of a stage that ran after the meeting: the one it is given and any the council ordered for it. */
const ran = (m: Meeting, stage: string) => { const own = new Set([m.stages.find(s => s.id === stage)?.lever, ...(m.ordered ?? []).filter(o => o.stage === stage).map(o => o.lever)]);
  return (m.after ?? []).filter(l => l.result === 'pulled' && own.has(l.lever)).map(l => l.lever); };

/** What the council did then: its own numbers, its own orders. */
export const asItWas: Decide = m => m.stages.map(s => {
  const o = m.ordered?.find(x => x.stage === s.id);
  return { stage: s.id, choice: o ? 'act' : 'none', ...(o ? { lever: o.lever } : {}), cause: '', on: s.shown.value, target: s.target };
});

/** A council that never does anything, on the same numbers. A decision is worth something only by what it adds to this one. */
export const nothing: Decide = m => m.stages.map(s => ({ stage: s.id, choice: 'none', cause: '', on: s.read?.value ?? null, target: s.read?.target ?? null }));

/** Can the council itself see that the lever has something to do? null = it cannot tell, and then it does not ask for it. */
function useful(when: string, s: StageIn, m: Meeting): boolean | null {
  switch (when) {
    case 'room_short': return s.room == null || s.queue.value === null ? null : s.queue.value + (s.running ?? 0) > s.room;
    case 'supply_short': return s.read ? s.read.red : s.red ?? null;
    // The review ledger does not say it here, so the lever's own last answer does.
    case 'reviewer_failing': { const last = m.levers.filter(l => l.lever === 'reviewer-swap').at(-1); return last ? last.result === 'pulled' : null; }
    case 'evidence_missing': return s.queue.value === null ? null : s.queue.value > 0; // the judge's queue is the cells whose proof is missing
    default: return null;
  }
}

/** The council's decision with what this work adds, one part at a time: `context` = what was tried and what it brought, `sight` = the
 *  repaired numbers, `logic` = ask first whether the lever has something to do, and give a stage it cannot help to its owner with the cause. */
export function decideWith(p: LeverPolicy, parts: { readonly context: boolean; readonly sight: boolean; readonly logic: boolean }): Decide {
  return m => {
    const now = Date.parse(m.at), checkAt = new Date(now + p.check_min * 60_000).toISOString(); // not-policy: unit conversion
    return m.stages.map(s => {
      const r = parts.sight && s.read ? s.read : { value: s.shown.value, target: s.target, red: s.red ?? null };
      const say = (choice: Decision['choice'], cause: string, more: Partial<Decision> = {}): Decision => ({ stage: s.id, choice, cause, on: r.value, target: r.target, ...more });
      if (parts.sight && (r.value === null || r.target === null)) return say('unknown', r.value === null ? 'its output was not measured' : 'its target was not measured');
      const short = parts.logic && r.value !== null && r.target !== null ? r.value < r.target : r.red === true;
      if (!short) return say('none', parts.logic ? 'enough' : '');
      const lever = parts.context ? p.levers.find(l => l.stage === s.id)?.id : m.ordered?.find(o => o.stage === s.id)?.lever ?? s.lever;
      const rule = p.levers.find(l => l.id === lever), hand = (why: string) => parts.logic ? say('none', `owner: ${s.owner} · ${why}`, { expected: `above ${r.value}`, checkAt }) : say('none', why);
      if (!lever) return hand('no lever of this stage ever had work');
      const answers = m.levers.filter(l => l.lever === lever && now - Date.parse(l.at) < p.bar_h * HOUR), since = answers.slice(answers.map(l => l.result).lastIndexOf('pulled') + 1);
      const fits = parts.logic && rule ? useful(rule.use_when, s, m) : null;
      if (parts.context && since.length > 0 || parts.logic && fits !== true) return hand(fits === false ? `${lever} has nothing to do (${rule!.use_when})` : since.length ? `${lever} failed ${since.length} times: ${since.at(-1)!.why}` : `nothing shows that ${lever} has something to do`);
      return say('act', r.value === null ? 'red' : `${r.value} of ${r.target}`, { lever, expected: `above ${r.value}`, checkAt, undo: rule?.undo });
    });
  };
}

export type Grade = 'right' | 'wrong' | 'unknown' | 'not-graded';
const HANDED = 'the stage was short and it went to an owner who had no command to run';
export interface Graded extends Decision { readonly at: string; readonly grade: Grade; readonly why: string }

/** One decision against the truth of that moment. */
export function gradeOne(d: Decision, m: Meeting): { grade: Grade; why: string } {
  const s = m.stages.find(x => x.id === d.stage)!, real = s.true?.value ?? null, answers = (m.after ?? []).filter(l => l.lever === d.lever);
  // Every landing passed a check and a door, so those two counts are floors, not totals.
  const floor = d.stage === 'pregate' || d.stage === 'train';
  const target = s.read?.target ?? null;
  if (d.choice === 'unknown') return { grade: 'unknown', why: d.cause };
  if (d.on === null) return d.choice === 'act' ? { grade: 'wrong', why: 'it acted on a number nobody had measured' } : { grade: 'unknown', why: 'no number' };
  if (real === null) return { grade: 'unknown', why: 'no other ledger counted it' };
  if (!(floor ? d.on >= real || near(d.on, real) : near(d.on, real))) return { grade: 'wrong', why: `it read ${d.on}, the ledger says ${real}` };
  const short = target === null ? null : real < target, pulled = answers.some(l => l.result === 'pulled');
  if (d.choice === 'act') {
    if (short === false) return { grade: 'wrong', why: `the stage gave enough (${real} of ${target})` };
    return pulled ? { grade: 'right', why: 'the lever had something to do' } : { grade: 'wrong', why: answers.length ? `the lever had nothing to do: ${answers[0]!.why}` : 'no door ran it' };
  }
  if (short === null) return { grade: 'not-graded', why: 'the target of that moment is not known' };
  if (!short) return { grade: 'right', why: 'the stage gave enough' };
  const missed = ran(m, d.stage)[0];
  if (missed) return { grade: 'wrong', why: `${missed} had something to do and was not named` };
  return d.cause.startsWith('owner: ') ? { grade: 'wrong', why: HANDED } // 176 such orders of 12-21 to 12-23 ended as a card, none in a better number
    : { grade: 'wrong', why: 'the stage was short and nobody was told' };
}

/** What a decision may see. */
export const blind = ({ after: _after, ordered: _ordered, ...m }: Meeting): Meeting => ({ ...m, stages: m.stages.map(({ true: _true, trueQueue: _trueQueue, ...s }) => s) });

export function replay(meetings: readonly Meeting[], decide: Decide): { rows: Graded[]; right: number; wrong: number; unknown: number; handed: number; acts: number; actsRight: number; repeated: number; missed: number } {
  const rows = meetings.flatMap(m => decide(decide === asItWas ? m : blind(m)).map(d => ({ ...d, at: m.at, ...gradeOne(d, m) })));
  const n = (g: Grade) => rows.filter(r => r.grade === g).length, acts = rows.filter(r => r.choice === 'act');
  const repeated = meetings.slice(1).flatMap((m, i) => rows.filter(r => r.at === m.at && r.choice === 'act' && rows.some(q => q.at === meetings[i]!.at && q.stage === r.stage && q.lever === r.lever && q.grade === 'wrong'))).length;
  return { rows, right: n('right'), wrong: n('wrong'), unknown: n('unknown'), handed: rows.filter(r => r.why === HANDED).length, acts: acts.length, actsRight: acts.filter(r => r.grade === 'right').length, repeated,
    // a lever that really ran in this hour and that the decision did not name
    missed: rows.filter(r => { return ran(meetings.find(x => x.at === r.at)!, r.stage).some(l => l !== r.lever); }).length };
}
