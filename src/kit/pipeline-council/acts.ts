// COUNCIL-ACTS-NOT-WORDS: what the hourly council does about the stages that hold landings back, and what came of it 20 minutes later.
// Ledger: <state>/cos/council/acts.jsonl (one row per act, one row per result). Policy: pipeline-council.yaml acts.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { barWhy, type LeverSaid, type Outcome } from './bars.js';
import type { StageRow, StageTable } from '../stage-capacity/index.js';

export interface ActsPolicy { readonly stages_max: number; readonly check_min: number; readonly run_by_min: number; readonly bar_h: number; readonly better_ratio: number; readonly org_after: number }
export type ActKind = 'door' | 'value' | 'cell';
export interface Act {
  readonly id: string; readonly at: string; readonly stage: string; readonly owner: string; readonly kind: ActKind;
  /** the lever, the ops value or the cell */
  readonly act: string; readonly what: string; readonly value: number | null; readonly target: number | null; readonly queue: number | null;
  readonly due: string; readonly checkAt: string;
}
export interface ActResult { readonly of: string; readonly at: string; readonly result: 'better' | 'no-effect' | 'not-run' | 'unmeasured'; readonly value: number | null; readonly queue: number | null; readonly why: string }
type Row = Act | ActResult;
export type Board = Pick<StageTable, 'at' | 'stages' | 'verdict'>;
const MIN = 60_000; // not-policy: unit conversion

const path = (home: string) => join(home, 'acts.jsonl');
export function readActs(home: string): { act: Act; result: ActResult | null }[] {
  if (!existsSync(path(home))) return [];
  const rows = readFileSync(path(home), 'utf8').split('\n').flatMap(l => { try { return l ? [JSON.parse(l) as Row] : []; } catch { return []; } });
  const results = new Map(rows.filter((r): r is ActResult => 'of' in r).map(r => [r.of, r]));
  return rows.filter((r): r is Act => 'id' in r).map(act => ({ act, result: results.get(act.id) ?? null }));
}
const write = (home: string, rows: readonly Row[]) => { mkdirSync(home, { recursive: true }); if (rows.length) appendFileSync(path(home), rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };

/** The stages to act on: the measured front first, then the longest time to clear the queue. Two stages behind one lever are one problem. Pure. */
export function stuckStages(b: Board, p: ActsPolicy): StageRow[] {
  const hours = (s: StageRow) => (s.queue ?? 0) / Math.max(s.value ?? 0, 1);
  const seen = new Set<string>();
  return b.stages.filter(s => s.red === true).sort((x, y) => Number(y.id === b.verdict.front) - Number(x.id === b.verdict.front) || hours(y) - hours(x))
    .filter(s => { const k = `${s.owner}:${s.lever}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, p.stages_max);
}

/** Acts that did nothing for a stage in the last `bar_h` hours: the council may not order them again. What the lever said and what the acts
 *  brought are read in the order they were ordered, so an old success never clears a newer failure. Pure. */
export function barred(stage: StageRow, history: readonly { act: Act; result: ActResult | null }[], said: readonly LeverSaid[], p: ActsPolicy, nowMs: number): Map<string, string> {
  const outcomes = new Map<string, Outcome[]>(), add = (act: string, o: Outcome) => outcomes.set(act, [...outcomes.get(act) ?? [], o]);
  if (stage.lever) for (const s of said) if (s.lever === stage.lever && s.result === 'failed') add(stage.lever, { at: s.at, result: 'failed', why: s.why || 'the lever failed' });
  for (const { act, result: r } of history) if (act.stage === stage.id && act.kind !== 'cell' && (act.kind !== 'door' || act.owner === stage.owner))
    add(act.act, { at: act.at, result: r?.result ?? 'pending', why: r ? `${r.result}: ${r.why}` : 'awaiting a result' });
  return new Map([...outcomes].flatMap(([act, list]) => { const why = barWhy(list, p.bar_h, nowMs); return why ? [[act, why] as const] : []; }));
}

export interface ActIo {
  said(owner: string): readonly LeverSaid[];
  /** the row the owner's lever runs on */
  order(stage: string): void;
  /** one bounded ops-value step for the stage · null = none to take now */
  value(stage: string, barred: ReadonlySet<string>): Promise<{ key: string; from: number; to: number } | null>;
  /** the ops-value steps that were taken before and set back, with what they brought */
  setBack?(stage: string): Promise<ReadonlyMap<string, string>>;
  /** opens the repair cell for the stage, or finds the open one */
  cell(stage: StageRow, tried: ReadonlyMap<string, string>, cause?: string): { id: string; taken: boolean } | Promise<{ id: string; taken: boolean }>;
  /** a measured cause that is not the stage's own · null = none known */
  cause?(stage: StageRow): { owner: string; why: string } | null;
}

/** One act for each stuck stage. A measured cause elsewhere goes to the one who owns it: the stage's own lever cannot reach it. Else the owner's lever, else one step of an ops value, else a repair cell that carries what was tried. */
export async function decideActs(home: string, b: Board, p: ActsPolicy, io: ActIo, nowMs: number, record = true): Promise<Act[]> {
  const history = readActs(home), acts: Act[] = [], at = new Date(nowMs).toISOString();
  for (const s of stuckStages(b, p)) {
    const bars = barred(s, history, io.said(s.owner), p, nowMs), cause = io.cause?.(s) ?? null;
    const back = await io.setBack?.(s.id) ?? new Map<string, string>(), tried = new Map([...bars, ...back]);
    // Work waits while places are free: more places do not help, the hand-out is slow or refuses. The reader must not have to find that alone.
    // The pregate row counts the free places, every other row the places there are.
    const free = s.id === 'pregate' ? s.room ?? 0 : (s.room ?? 0) - (s.running ?? s.room ?? 0);
    if ((s.queue ?? 0) > 0 && free > 0) tried.set('more room', `${s.queue} wait while ${free} places are free: look at how often ${s.owner} hands work out and what it refuses`);
    let pick: Pick<Act, 'kind' | 'act' | 'what'> & { owner?: string };
    const step = cause || s.lever && !bars.has(s.lever) ? null : await io.value(s.id, new Set(bars.keys()));
    if (cause) { const c = await io.cell(s, tried, cause.why); pick = { kind: 'cell', act: c.id, owner: cause.owner, what: `repair cell ${c.id}${c.taken ? ' (a hand has it)' : ''}: ${cause.why}` }; }
    else if (s.lever && !bars.has(s.lever)) { io.order(s.id); pick = { kind: 'door', act: s.lever, what: `${s.owner} runs ${s.lever}` }; }
    else if (step) pick = { kind: 'value', act: step.key, what: `${step.key} ${step.from} → ${step.to}` };
    else { const c = await io.cell(s, tried); pick = { kind: 'cell', act: c.id, what: `repair cell ${c.id}${c.taken ? ' (a hand has it)' : ''}` }; }
    if (back.size) pick = { ...pick, what: `${pick.what} · not again: ${[...back].map(([k, why]) => `${k} ${why}`).join('; ')}` };
    acts.push({ id: `${s.id}@${at}`, at, stage: s.id, owner: s.owner, ...pick, value: s.value, target: s.target, queue: s.queue,
      due: new Date(nowMs + p.run_by_min * MIN).toISOString(), checkAt: new Date(nowMs + p.check_min * MIN).toISOString() });
  }
  if (record) write(home, acts); // an act nobody may take has no result to look for
  return acts;
}

/** The result of every act whose time has come. A lever that said it could not act is closed at once. */
export function checkActs(home: string, b: Board | null, p: ActsPolicy, io: Pick<ActIo, 'said'> & { taken(cell: string): boolean }, nowMs: number): ActResult[] {
  const out: ActResult[] = [], at = new Date(nowMs).toISOString();
  for (const { act, result } of readActs(home)) {
    if (result) continue;
    const s = b?.stages.find(x => x.id === act.stage), end = (result: ActResult['result'], why: string) => out.push({ of: act.id, at, result, value: s?.value ?? null, queue: s?.queue ?? null, why });
    const said = act.kind === 'door' ? io.said(act.owner).filter(r => r.lever === act.act && Date.parse(r.at) >= Date.parse(act.at)) : [];
    const failed = said.find(r => r.result === 'failed');
    if (failed) { end('not-run', failed.why ?? 'the lever failed'); continue; }
    if (act.kind === 'door' && !said.some(r => r.result === 'pulled')) { if (nowMs >= Date.parse(act.due)) end('not-run', `${act.owner} did not run it by ${act.due}`); continue; }
    if (nowMs < Date.parse(act.checkAt)) continue;
    if (act.kind === 'cell' && !io.taken(act.act)) { if (nowMs >= Date.parse(act.due)) end('not-run', 'no hand took the cell'); continue; }
    if (!b || !s || s.value === null || s.red === null || Date.parse(b.at) < Date.parse(act.checkAt)) { if (nowMs >= Date.parse(act.checkAt) + 60 * MIN) end('unmeasured', 'the stage was not measured'); continue; }
    const more = act.value !== null && s.value > act.value * (1 + p.better_ratio), less = act.queue !== null && s.queue !== null && s.queue < act.queue * (1 - p.better_ratio);
    end(!s.red || more || less ? 'better' : 'no-effect', `${act.value} → ${s.value}/h, waiting ${act.queue} → ${s.queue}`);
  }
  write(home, out);
  return out;
}

/** Stages still red in this meeting that the last `org_after - 1` meetings acted on and nothing got better (a cell nobody has finished is nothing better): a question of owner, role or target, which is OP's. Pure. */
export function organisational(before: readonly { act: Act; result: ActResult | null }[], b: Board, p: ActsPolicy): string[] {
  const meetings = [...new Set(before.map(h => h.act.at))].slice(1 - p.org_after);
  if (meetings.length < p.org_after - 1) return [];
  return b.stages.filter(s => s.red === true && meetings.every(m => before.some(h => h.act.at === m && h.act.stage === s.id && h.result?.result !== 'better'))).map(s => s.id);
}

/** The meeting on one page: every stage with its change since the last meeting, the acts, and what the last ones did. */
export function councilPage(b: Board, before: Board | null, acts: readonly Act[], last: readonly { act: Act; result: ActResult | null }[], org: readonly string[]): string {
  const n = (v: number | null | undefined) => v === null || v === undefined ? 'not measured' : String(v);
  const diff = (now: number | null | undefined, was: number | null | undefined) => typeof now === 'number' && typeof was === 'number' && now !== was ? ` (${now > was ? '+' : ''}${Math.round((now - was) * 10) / 10})` : '';
  return [`Front: ${b.verdict.front ?? 'none'} · measured ${b.at}`,
    ...b.stages.map(s => { const w = before?.stages.find(x => x.id === s.id); return `${s.red ? 'RED' : s.red === null ? '?' : 'ok'} ${s.id}: waiting ${n(s.queue)}${diff(s.queue, w?.queue)} · ${n(s.value)} of ${n(s.target)}${diff(s.value, w?.value)} · oldest ${n(s.queueAgeMin)} min`; }),
    ...acts.map(a => `ACT ${a.stage}: ${a.what} · ${a.owner} by ${a.due.slice(11, 16)}Z · look at ${a.stage} ${n(a.value)}/h, waiting ${n(a.queue)} at ${a.checkAt.slice(11, 16)}Z`),
    ...last.map(({ act, result }) => `LAST ${act.stage}: ${act.what} → ${result ? `${result.result} (${result.why})` : 'no result yet'}`),
    ...(org.length ? [`OP: ${org.join(', ')} did not get better in any of the last meetings, so the owner, the role or the target is the question`] : [])].join('\n');
}
