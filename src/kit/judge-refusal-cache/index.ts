import type { BookkeepingRow } from '../judge-queue/bookkeeping.js';
// kit/judge-refusal-cache — JUDGE-SIGN-BUDGET-REFUSAL-CACHE (0.4.17 P0 · OP 12-16 01:2x): the judge butler's refusals are carried
// while their inputs stand still, so the per-tick signing budget goes to cells that changed.
//
// S: 12-16 00:28–00:52 KST tick — refused 169 · 413 cells «틱 서명 예산 소진 — 다음 틱» · signed 0 · queue 725 · median judge wait
//    597 min · greens 1/h (target 10). The refused cells were the same cells refused for the same reason the tick before
//    («Complete review_core» 62 · «Complete core» 36 · «Complete sim» 16): each one re-read the checklist, re-read PR facts and
//    re-assessed its scenes before the settlement formula said «no» again — and the cells behind them never got a turn.
// C: a refusal is a fact about inputs — the cell's PR heads, its receipts (same-head pregate · scene summaries · E4 lines) and its
//    contract. The door (kit/judge-door) already holds some of them, but only after a checklist read, never for a contract or
//    criterion refusal, and blind to a new scene summary on disk.
// Q: how does a tick skip what cannot change and still see what did?
// A: one cache row per refusal {cell · key · why · at} in the butler home (refusal-cache.jsonl · one appended line per judgment).
//    key = cell id ⊕ PR heads ⊕ receipts (PR facts ⊕ the cell's evidence lines) ⊕ the scene summaries bound to its PRs ⊕ contract
//    (criterion · contract · doneProof · judging rules version). Same key and younger than the policy age → carried (its reason, no
//    judgment) · a new key → judged first in the tick · same key past the age → judged again after them (a fix outside the tracked
//    inputs is still seen).
//
// 세 얼굴: 관측 = TickReport.refusalCache {carried · oldestCarriedMin · aged · changed · fresh · written} ⊕ each carried row in
//          signRefused with `carriedMin` ⊕ the KPI line suffix (refusalCarryLine) / 판단 근거 = the key parts below ⊕ the age
//          (agent.yaml policies.refusal_cache_max_age_min · 0 / absent = off) / 수복과 인계 = a carried refusal keeps the request its
//          first judgment sent to the owner (sim-request · must-return) · the next input change or the age re-judges it.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendAuditSafe } from '../audit-ledger/index.js';
import { evidenceFacts, judgedFact } from '../judge-door/index.js';
import type { LiveProofWait } from '../requirement-judge/live-proof.js';

export const REFUSAL_CACHE_FILE = 'refusal-cache.jsonl';
// v1 did not distinguish review waits from evidence gaps. Rejudge once even on unchanged inputs.
export const REFUSAL_CACHE_SCHEMA = 'judge-refusal-cache/2';

/** The cell fields a refusal depends on (derived fields such as `verifiedSimE4` are left out — they follow the evidence). */
export interface RefusalCacheCell {
  readonly id: string;
  readonly status: string;
  readonly evidence?: string | null;
  readonly doneCriterion?: string | null;
  readonly contract?: unknown;
  readonly doneProof?: unknown;
}

export interface RefusalKeyInput {
  readonly cell: RefusalCacheCell;
  /** PR numbers the cell's evidence cites. */
  readonly prs: readonly number[];
  /** PR facts as the tick's view holds them (a PR with no fact is keyed as absent). */
  readonly facts: ReadonlyMap<number, unknown>;
  /** Scene summary run ids bound to a PR («<pr>-<head12>…»). */
  readonly scenes: (pr: number) => readonly string[];
  readonly mainBaseline?: string;
  /** The judging rules version (RULES_VERSION) — new rules re-judge. Not the butler's install commit: a rail update moved every
   *  key's contract part and re-opened every door (JUDGE-DOOR-BLOCK-REPEAT · 12-17 392 of 629 re-blocks). */
  readonly rules?: string | null;
}

/** One fingerprint per input class (16 hex) and the key over all of them. */
export interface RefusalKey {
  readonly key: string;
  readonly parts: { readonly head: string; readonly receipt: string; readonly scene: string; readonly contract: string };
}

const fp = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const rec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function refusalKey(input: RefusalKeyInput): RefusalKey {
  const prs = [...new Set(input.prs)].sort((a, b) => a - b);
  const facts = prs.map(pr => [pr, input.facts.get(pr) ?? null] as const);
  const head = fp(facts.map(([pr, f]) => [pr, rec(f) ? [f.merged ?? null, f.landedHead ?? null, f.ledgerHead ?? null] : null]));
  const receipt = fp([evidenceFacts(input.cell.evidence), facts.map(([pr, f]) => [pr, judgedFact(f)])]); // the same input view as the door
  const scene = fp([input.mainBaseline, prs.map(pr => [pr, [...input.scenes(pr)].sort()])]);
  const contract = fp([input.cell.status, input.cell.doneCriterion ?? '', input.cell.contract ?? null, input.cell.doneProof ?? null, input.rules ?? '']);
  return { key: fp([REFUSAL_CACHE_SCHEMA, input.cell.id, head, receipt, scene, contract]), parts: { head, receipt, scene, contract } };
}

/** Main runs can settle any PR. Hash the sorted ids once per tick. */
export const baselineFingerprint = (ids: string[]): string => fp(ids.sort());

/** Index scene summary run ids by the PR they bind («<pr>-<hex12>…» · main baselines and anything else are left out). */
export function scenesByPr(runIds: Iterable<string>): ReadonlyMap<number, readonly string[]> {
  const out = new Map<number, string[]>();
  for (const id of runIds) {
    const m = /^(\d+)-[0-9a-f]{12}/iu.exec(id);
    if (!m) continue;
    const pr = Number(m[1]);
    const list = out.get(pr);
    if (list) list.push(id); else out.set(pr, [id]);
  }
  return out;
}

export interface RefusalCacheRow {
  readonly cell: string;
  readonly key: string;
  readonly parts: RefusalKey['parts'];
  readonly why: string;
  readonly wait?: 'review' | LiveProofWait;
  readonly bookkeeping?: BookkeepingRow;
  /** The judge could not find out (see `refusalUnsure`). Written only when true. */
  readonly unsure?: true;
  readonly at: string;
}

/** JUDGE-COUNTS-HOW-GREENS-CAME (12-30): is this refusal a «could not find out»? The proof was there to be read and the reader did
 *  not see it measured, or a real proof whose state nobody could tell. Such a refusal says nothing settled about the cell.
 *  `notSeen` = the row reader's «not seen» answer (kit/requirement-judge/scene-row-review ROW_NOT_SEEN). */
export function refusalUnsure(input: { readonly wait?: RefusalCacheRow['wait']; readonly answers?: Iterable<string>; readonly notSeen: string }): boolean {
  if (input.wait === 'live-unknown') return true;
  for (const answer of input.answers ?? []) if (answer === input.notSeen) return true;
  return false;
}

const isRow = (v: unknown): v is RefusalCacheRow => rec(v) && typeof v.cell === 'string' && typeof v.key === 'string' &&
  typeof v.why === 'string' && (v.wait === undefined || v.wait === 'review' || v.wait === 'live-proof' || v.wait === 'live-unknown') && typeof v.at === 'string' && Number.isFinite(Date.parse(v.at)) && rec(v.parts);

/** The newest row per cell (rows in write order). */
export function foldRefusalCache(rows: Iterable<unknown>): Map<string, RefusalCacheRow> {
  const out = new Map<string, RefusalCacheRow>();
  for (const r of rows) if (isRow(r)) out.set(r.cell, { cell: r.cell, key: r.key, parts: r.parts, why: r.why, ...(r.wait ? { wait: r.wait } : {}), ...(r.bookkeeping && typeof r.bookkeeping === 'object' ? { bookkeeping: r.bookkeeping } : {}), ...(r.unsure === true ? { unsure: true as const } : {}), at: r.at });
  return out;
}

/** Read the ledger (the rotated generation first, then the live file) · unreadable / torn lines are skipped. */
export function readRefusalCache(home: string): Map<string, RefusalCacheRow> {
  const path = join(home, REFUSAL_CACHE_FILE);
  const rows: unknown[] = [];
  for (const p of [`${path}.1`, path]) {
    let text = '';
    try { text = readFileSync(p, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* a torn line is no row */ }
    }
  }
  return foldRefusalCache(rows);
}

/** Append one row (fail-soft: a write fault means the cell is judged again next tick, never a wrong carry). */
export function appendRefusalCache(home: string, row: RefusalCacheRow): boolean {
  return appendAuditSafe(join(home, REFUSAL_CACHE_FILE), REFUSAL_CACHE_SCHEMA, { ...row });
}

/** What the tick does with a sign candidate: `carry` the refusal · judge it as `fresh` (no row) / `changed` (an input moved) ·
 *  or `aged` (unchanged but older than the policy age). maxAgeMs ≤ 0 = the cache is off (every candidate is fresh). */
export type RefusalDecision = 'carry' | 'aged' | 'changed' | 'fresh';
export function refusalDecision(row: RefusalCacheRow | undefined, key: string, nowMs: number, maxAgeMs: number): RefusalDecision {
  if (!(maxAgeMs > 0) || !row) return 'fresh';
  if (row.key !== key) return 'changed';
  const age = nowMs - Date.parse(row.at);
  return age >= 0 && age < maxAgeMs ? 'carry' : 'aged';
}

/** Judge order inside a tick: an input change (or a never-judged cell) first · an aged refusal after · a carried one last. */
export const refusalRank = (d: RefusalDecision): number => (d === 'carry' ? 2 : d === 'aged' ? 1 : 0);

/** Which input class moved between two rows (observation: the changed count by class). */
export function changedParts(before: RefusalKey['parts'], after: RefusalKey['parts']): string[] {
  return (Object.keys(after) as Array<keyof RefusalKey['parts']>).filter(k => before[k] !== after[k]);
}

/** JUDGE-COUNTS-HOW-GREENS-CAME (12-30): 23 to 30 December 579 of 1,576 greens (37 %) were signed three hours or more after the cell's
 *  last refusal row, and no ledger said whether an input had moved or only the age had made the judge look again. So a longer age
 *  could not be weighed: it saves the looks that end in the same refusal (5,464 in one day) and delays every green of the second
 *  kind. This names how a green came, seen from the refusal the cell held when the round was planned:
 *    first  = the cell held no refusal · moved = a recorded input moved (the key) · unread = the same key, but a PR fact of the
 *    cell was only carried, not read, so it was looked at again · aged = the same key and only the age ran out · kept = the
 *    refusal was still carried (the green came by another way than the sign line).
 *  One `came` per sign case (cases.jsonl · extra.came) and the sums per round in TickReport.refusalCache.greens. */
export type GreenCame = 'first' | 'moved' | 'unread' | 'aged' | 'kept';
export interface GreenCameFrom {
  readonly how: GreenCame;
  /** The input classes that moved (how = moved). */
  readonly parts?: readonly string[];
  /** Minutes since the refusal the cell held, and what it waited for. */
  readonly refusedMin?: number;
  readonly wait?: RefusalCacheRow['wait'];
  readonly unsure?: true;
}

/** `sameKey` = the recorded inputs are the ones of the refusal (a «changed» with the same key is a fact that was only carried). */
export function greenCame(decision: RefusalDecision, row: RefusalCacheRow | undefined, key: RefusalKey, nowMs: number): GreenCameFrom {
  if (!row || decision === 'fresh') return { how: 'first' };
  const sameKey = row.key === key.key;
  const how: GreenCame = decision === 'carry' ? 'kept' : decision === 'aged' ? 'aged' : sameKey ? 'unread' : 'moved';
  const at = Date.parse(row.at);
  return { how, ...(how === 'moved' ? { parts: changedParts(row.parts, key.parts) } : {}),
    ...(Number.isFinite(at) ? { refusedMin: Math.max(0, Math.floor((nowMs - at) / 60_000)) } : {}), // not-policy: unit conversion
    ...(row.wait ? { wait: row.wait } : {}), ...(row.unsure ? { unsure: true as const } : {}) };
}

export interface RefusalCacheStats {
  /** policies.refusal_cache_max_age_min in force. */
  readonly maxAgeMin: number;
  /** refusals carried this tick (no judgment) and the oldest carried row's age. */
  carried: number;
  oldestCarriedMin: number | null;
  /** candidates judged because their row aged out · because an input moved (per class) · because no row existed. */
  aged: number;
  changed: number;
  changedBy: Record<string, number>;
  fresh: number;
  /** rows appended this tick. */
  written: number;
  /** greens of this tick by how they came (JUDGE-COUNTS-HOW-GREENS-CAME). */
  greens: Record<GreenCame, number>;
}

export const emptyRefusalCacheStats = (maxAgeMin: number): RefusalCacheStats =>
  ({ maxAgeMin, carried: 0, oldestCarriedMin: null, aged: 0, changed: 0, changedBy: {}, fresh: 0, written: 0, greens: { first: 0, moved: 0, unread: 0, aged: 0, kept: 0 } });

/** The tick KPI line suffix (E1): «· refusals carried N (oldest M min)» — empty when the cache is off. */
export function refusalCarryLine(stats: Pick<RefusalCacheStats, 'carried' | 'oldestCarriedMin'> | undefined | null): string {
  if (!stats) return '';
  return ` · refusals carried ${stats.carried}${stats.oldestCarriedMin !== null ? ` (oldest ${stats.oldestCarriedMin} min)` : ''}`;
}
