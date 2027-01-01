/**
 * LAND-CELL-LINK-ALWAYS (0.3.38 P0 · OP 11-27 11:13 fed analysis): 13 of 16 lands in an hour cited no 0.3.38 cell, three
 * cycles in a row → greens 3/h while lands 16/h.
 * S: the cell link (#40350) lived only inside the land graph's own land branch, so lands by op-direct-land-v2 / coach-land /
 *    `pr land` / TA never linked (20 of 46 merges on 11-27 morning) — and its «칸» matcher wanted a line holding only ids,
 *    while hands write «칸: 닫음: ID (…)» / «칸: **ID** 후속».
 * C: green stays ONE definition (판정 집사 · GREEN-DEFINITION-ONE): this step only cites the PR on the cell; the butler signs on
 *    its next wake (it wakes on a checklist change). No new gate: nothing here refuses or delays a land.
 * Q: how does every merge to main reach its cell, whatever path merged it?
 * A: one post-merge sweep over main (the land steward's tick runs it after the body tick; `eln land steward cell-link` runs it
 *    by hand / as a backfill): merged PRs since the cursor → {@link matchMerged} → `evidence add #PR` on each open cell →
 *    the butler's done-when for that cell: met → nothing to say (the butler signs) · not met → ONE line to the cell owner
 *    naming what is missing · no cell → ONE line to OP (land-graph is a machine sender: it folds into the 30-min OP digest).
 *    CELLLESS-PR-AUTO-CELL (0.3.38 P1): with a `register` port the no-cell merge first gets an auto-registered cell
 *    (src/land-graph/auto-cell.ts · policy graphs/loop-agents/land-steward/cell-auto.yaml) → evidence #PR → one OP digest line;
 *    the plain «no cell» line stays only for a skipped / refused auto-cell.
 *
 * 세 얼굴: 관측 = <stateRoot>/land-graph/cell-link.jsonl (one row per merged PR: action · cells · basis) ⊕ the steward report's
 * `cellLink` summary · 판단 근거 = {@link matchMerged} (structured: «칸» line ids · title token · branch · files) ·
 * 수복과 인계 = unmatched → OP digest line «register the cell or add a 칸: line»; missing done-when → the owner's line.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChecklistAddInput, ChecklistItem } from '../release-loop/checklist.js';
import { loadGeneratorCaps, type GeneratorCaps } from '../kit/generator-caps/index.js';
import { readJsonlTailCached, type TailCursor } from '../kit/incremental-tail/index.js';
import { planAutoCell, type AutoCellPolicy } from './auto-cell.js';
import { cellsOfScenes, matchMerged, type MergedLink } from './cell-link.js';
import type { PrInfo } from './land-graph.js';
import { acquireLock, landHome } from './land-lock.js';
import { ownAutoRows, WAITING_ROWS } from './auto-cell-rows.js';
import type { GoalContract } from '../kit/goal-contract/index.js';

export interface MergedPr extends PrInfo { mergedAt: string;
  /** The scenes («world/ID») this change brought to main · null = they could not be read: the change is looked at again, not written off. */ scenes?: readonly string[] | null }
export type DoneWhen = { kind: 'sign' } | { kind: 'security' } | { kind: 'missing'; missing: readonly string[] } | null;

export interface SweepDeps {
  now(): Date;
  stateRoot: string;
  /** PRs merged into main at or after `sinceIso` (oldest first is not required). */
  listMerged(sinceIso: string): MergedPr[] | Promise<MergedPr[]>;
  /** The release in play and its cells · null = no release.graph.version (the sweep skips, it never guesses). */
  checklist(): { version: string; items: ChecklistItem[] } | null;
  attach(version: string, cell: string, pr: number): void;
  /** The butler's done-when for a cell right after the attach (null = unknown → no owner line). */
  doneWhen?(version: string, cell: string): DoneWhen;
  post(to: string, body: string): void;
  /** CELLLESS-PR-AUTO-CELL: register a cell in the release (throws when the ledger refuses the id). Absent = no auto-cell. */
  register?(version: string, input: ChecklistAddInput): void;
  /** The auto-cell policy (graphs/loop-agents/land-steward/cell-auto.yaml). Throws → the sweep falls back to the OP line. */
  autoCellPolicy?(): AutoCellPolicy;
  /** Outside brain and guarded board write; missing or refused answers leave the cell waiting. */
  writeRows?(pr: MergedPr, id: string): Promise<unknown>;
  saveRows?(version: string, cell: ChecklistItem, contract: GoalContract): void;
  /** NO-AUTO-PAPER-CELLS ② — the auto-cell caps (graphs/policies/generator-caps.yaml · absent = that file). */
  generatorCaps?(): GeneratorCaps['celllessAutoCell'];
  dry?: boolean;
  /** First run without a cursor looks back this far (default 60 min). */
  lookbackMin?: number;
  /** Explicit window start (backfill) — overrides the cursor. */
  since?: string;
  /** Only the links by scene, at most this many cells: nothing else of the window is written, registered or told. */
  byScene?: number;
  /** When a cell was first written down; without it nothing is linked by its scene. */
  madeAt?(id: string): string | undefined;
  /** With `byScene`: only these cells. */
  only?: readonly string[];
  /** CELL-LINK-SWEEP-BUDGET (12-10): wall-clock budget for the per-PR loop (live = cell-auto.yaml sweep.budget_sec · absent = none). Past it the sweep
   *  stops, keeps the cursor at the last PR it finished and leaves the rest to the next wake (`deferred`). */
  budgetMs?: number;
  /** Release whatever the ports opened for this sweep (the live doneWhen's one judge-butler context). Always called. */
  close?(): void;
}

export interface SweepRow { pr: number; mergedAt: string; action: MergedLink['action'] | 'attach-failed' | 'auto-cell'; cells: string[]; basis?: string; unknown?: string[]; why?: string; notified?: string[] }
export interface SweepReport { version: string | null; since: string; scanned: number; rows: SweepRow[]; counts: Record<string, number>; posted: string[]; error?: string; deferred?: number }

interface SweepState { cursor?: string; done: Record<string, string> }
const statePath = (s: string) => join(landHome(s), 'cell-link-state.json');
const rowsPath = (s: string) => join(landHome(s), 'cell-link.jsonl');
/** Re-list a little before the cursor: GitHub's search index lags a merge by up to a few minutes. */
const OVERLAP_MS = 15 * 60_000;
const KEEP_DONE_MS = 3 * 86_400_000;
// CELL-LINK-SWEEP-BUDGET (12-10 16:2x): the sweep runs inside the land tick AFTER the body (graphs/triggers/land-graph.yaml ·
// 45-min goal deadline). 12-10 02:3x→07:1x: each live doneWhen built a full judge-butler context (144 s · 2.3 GB), the sweep
// wrote its cursor only at the very end, so every killed tick re-listed the same 100+ merges — six 45-min failed runs in a row
// and the land body woke once per 45 min. Budget (policy YAML) + per-PR state = the window can never snowball again.

function readState(s: string): SweepState {
  try { const v = JSON.parse(readFileSync(statePath(s), 'utf8')) as SweepState; return { ...v, done: v.done ?? {} }; } catch { return { done: {} }; }
}
function writeState(s: string, st: SweepState): void {
  mkdirSync(landHome(s), { recursive: true });
  const tmp = `${statePath(s)}.tmp`;
  writeFileSync(tmp, JSON.stringify(st));
  renameSync(tmp, statePath(s));
}

export async function sweepMainCellLinks(d: SweepDeps): Promise<SweepReport> {
  const release = d.dry ? undefined : acquireLock(d.stateRoot, undefined, undefined, 'cell-link.lock');
  try {
    if (!d.dry && !release) return { version: null, since: '', scanned: 0, rows: [], counts: {}, posted: [], error: 'cell-link sweep lock unavailable' };
    return await sweepOnce(d);
  } finally {
    try { d.close?.(); } catch { /* fail-open */ }
    release?.();
  }
}

async function sweepOnce(d: SweepDeps): Promise<SweepReport> {
  const now = d.now();
  const startedMs = performance.now();
  const budgetMs = d.budgetMs ?? Number.POSITIVE_INFINITY;
  const st = readState(d.stateRoot);
  let since = d.since ?? (st.cursor ? new Date(Date.parse(st.cursor) - OVERLAP_MS).toISOString() : new Date(now.getTime() - (d.lookbackMin ?? 60) * 60_000).toISOString());
  const empty = (error?: string): SweepReport => ({ version: null, since, scanned: 0, rows: [], counts: {}, posted: [], ...(error ? { error } : {}) });
  const cl = (() => { try { return d.checklist(); } catch { return null; } })();
  if (!cl) return empty('no release.graph.version checklist');
  // A waiting cell can outlive the normal overlap and the done ledger's retention.
  if (!d.since && cl.items.some(i => i.body?.includes(WAITING_ROWS))) {
    const waitingSince = readSweepRows(d.stateRoot).filter(r => r.action === 'auto-cell' && r.cells.some(id => cl.items.some(i => i.id === id && i.body?.includes(WAITING_ROWS))))
      .map(r => r.mergedAt).sort()[0];
    const registeredSince = cl.items.filter(i => i.body?.includes(WAITING_ROWS) && Number.isFinite(Date.parse(i.updatedAt))).map(i => new Date(Date.parse(i.updatedAt) - 24 * 60 * 60_000).toISOString()).sort()[0];
    const earliest = [waitingSince, registeredSince].filter((v): v is string => !!v).sort()[0];
    if (earliest && earliest < since) since = earliest;
  }
  let merged: MergedPr[];
  try { merged = await d.listMerged(since); } catch (e) { return { ...empty(`list merged failed: ${String(e).slice(0, 160)}`), version: cl.version }; }
  merged = merged.filter(p => Date.parse(p.mergedAt) >= Date.parse(since)).sort((a, b) => a.mergedAt.localeCompare(b.mergedAt));
  const rows: SweepRow[] = []; const posted: string[] = [];
  let items = cl.items;
  const unmatched: SweepRow[] = [];
  const toJudge: Array<{ id: string; owner: string; row: SweepRow }> = [];
  let policy: AutoCellPolicy | null = null; let policyError: string | undefined;
  if (d.register && d.autoCellPolicy) { try { policy = d.autoCellPolicy(); } catch (e) { policyError = String(e instanceof Error ? e.message : e).slice(0, 160); } }
  // NO-AUTO-PAPER-CELLS ② — at most caps.perDay NEW auto-cells in any rolling 24 h (rows with a registration basis) · a PR whose
  // cell id is already an open auto-cell of this release is cited there (same shape) instead of a new «<id>-<PR>» cell
  const caps = d.generatorCaps ? d.generatorCaps() : loadGeneratorCaps().caps.celllessAutoCell;
  const dayAgo = now.getTime() - 24 * 3_600_000;
  let autoNew = policy ? readSweepRows(d.stateRoot).filter(r => r.action === 'auto-cell' && !!r.basis && !r.basis.startsWith('same-shape') && Date.parse(r.at) >= dayAgo).length : 0;
  // Keep the original window if the process dies before its first checkpoint.
  if (!d.dry) mkdirSync(landHome(d.stateRoot), { recursive: true });
  if (!d.dry && !d.since && !st.cursor) {
    st.cursor = since;
    writeState(d.stateRoot, st);
  }
  const tryRows = async (pr: MergedPr, cell: ChecklistItem): Promise<void> => {
    if (!d.writeRows || !d.saveRows || d.dry || cell.status !== 'yellow' || !cell.body?.includes(WAITING_ROWS)) return;
    try {
      const fresh = d.checklist()?.items.find(i => i.id === cell.id);
      if (!fresh || fresh.status !== 'yellow' || !fresh.body?.includes(WAITING_ROWS)) return;
      cell = fresh;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const remaining = Math.max(0, budgetMs - (performance.now() - startedMs));
      if (!remaining) return;
      // Bound the brain call by the sweep budget so a stalled writer leaves the waiting row for retry.
      const answer = await Promise.race([d.writeRows(pr, cell.id), new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), Math.min(30_000, remaining)); })]).finally(() => { if (timer) clearTimeout(timer); });
      const contract = ownAutoRows(answer, pr, cell.id, items);
      if (!contract) return;
      d.saveRows(cl.version, cell, contract);
      items = items.map(i => i.id === cell.id ? { ...i, contract, body: (i.body ?? '').replace(`\n${WAITING_ROWS}`, '') } : i);
    } catch { /* keep the durable waiting marker and try on the next sweep */ }
  };
  const only = d.only ? new Set(d.only) : null;
  const bound = new Set(d.byScene === undefined ? [] : [...pipelineCellsByPr(readSweepRows(d.stateRoot))].flatMap(([pr, cells]) => cells.map(id => `${id} ${pr}`)));
  // The scenes that open cells wait for, read once: most changes of a long window brought none of them.
  const wanted = new Set(d.byScene === undefined ? [] : items.flatMap(i => (i.status === 'yellow' && (!only || only.has(i.id)) ? (i.contract?.core ?? []).map(c => c.proof?.ref) : [])));
  let deferred = 0;
  for (const [idx, pr] of merged.entries()) {
    if (performance.now() - startedMs >= budgetMs) { deferred = merged.length - idx; break; }
    const seen = !!st.done[String(pr.number)];
    if (!d.since && seen) {
      const waiting = items.find(i => i.source === `PR #${pr.number}` && i.status === 'yellow' && i.body?.includes(WAITING_ROWS));
      if (waiting) await tryRows(pr, waiting);
      continue; // the cursor overlap re-lists: one link row per PR, ever
    }
    const alreadyAttached = items.find(i => i.source === `PR #${pr.number}` && i.body?.includes(WAITING_ROWS) && new RegExp(`(?<![0-9])#${pr.number}(?![0-9])`).test(i.evidence ?? ''));
    if (!d.since && alreadyAttached) { await tryRows(pr, alreadyAttached); continue; }
    let board = items;
    if (d.byScene !== undefined) {
      if (!pr.scenes?.some(id => wanted.has(id))) continue;
      // A number that somebody else wrote on the cell says nothing about whose work it is, so it does not stand in the way of the link.
      const late = new Set(cellsOfScenes(pr, items, d.madeAt).filter(id => (!only || only.has(id)) && !bound.has(`${id} ${pr.number}`)));
      if (!late.size) continue;
      board = items.map(i => (late.has(i.id) ? { ...i, evidence: '' } : i));
    }
    const m = matchMerged(pr, board, d.madeAt);
    if (d.byScene !== undefined) {
      if (m.action !== 'attach' || !m.attach.every(a => a.basis === 'scene')) continue;
      if (only && !m.attach.every(a => only.has(a.id))) continue;
      if (rows.reduce((n, r) => n + r.cells.length, 0) + m.attach.length > d.byScene) break;
    }
    const row: SweepRow = { pr: pr.number, mergedAt: pr.mergedAt, action: m.action, cells: [...m.attach.map(a => a.id), ...m.cited, ...m.green] };
    if (m.attach.length) row.basis = [...new Set(m.attach.map(a => a.basis))].join(',');
    if (m.unknown.length) row.unknown = m.unknown;
    if (m.action === 'attach' && !d.dry) {
      const failed: string[] = [];
      for (const a of m.attach) {
        if (new RegExp(`(?<![0-9])#${pr.number}(?![0-9])`, 'u').test(items.find(i => i.id === a.id)?.evidence ?? '')) continue; // its number stands there already
        try { d.attach(cl.version, a.id, pr.number); } catch (e) { failed.push(`${a.id}: ${String(e).slice(0, 80)}`); continue; }
        const cell = items.find(i => i.id === a.id);
        items = items.map(i => (i.id === a.id ? { ...i, evidence: `${i.evidence ? `${i.evidence}\n` : ''}#${pr.number}` } : i));
        if (cell?.owner && d.byScene === undefined) toJudge.push({ id: a.id, owner: cell.owner, row });
      }
      if (failed.length) { row.action = 'attach-failed'; row.why = failed.join(' · '); }
    }
    if (m.action === 'unmatched' && pr.scenes === null) { row.action = 'attach-failed'; row.why = 'its scenes could not be read'; }
    else if ((m.action === 'unmatched' || m.action === 'unregistered') && policy && d.register) {
      // CELLLESS-PR-AUTO-CELL — idempotent on the PR number: a cell this PR already auto-registered (source «PR #N») is reused.
      const mine = items.find(i => i.source === `PR #${pr.number}`);
      const plan = mine ? null : planAutoCell(pr, items, policy, m.unknown);
      const same = !mine && plan?.kind === 'register' && caps.mergeSameShape && plan.sameShape
        ? items.find(i => i.id === plan.sameShape && i.status === 'yellow' && /^PR #\d+$/u.test(i.source ?? '')) : undefined;
      const overCap = !mine && !same && plan?.kind === 'register' && autoNew >= caps.perDay;
      if (overCap) row.why = `auto-cell cap ${caps.perDay}/24h reached (graphs/policies/generator-caps.yaml) — no cell · OP line`;
      else if (mine || plan?.kind === 'register') {
        let id = mine?.id ?? same?.id ?? (plan as Extract<typeof plan, { kind: 'register' }>).input.id;
        const why: string[] = [];
        if (!d.dry && !mine && !same && plan?.kind === 'register') {
          try { d.register(cl.version, plan.input); } catch (e1) {
            try { d.register(cl.version, { ...plan.input, id: plan.fallbackId }); id = plan.fallbackId; } catch (e2) { why.push(`register refused: ${String(e1).slice(0, 80)} · ${String(e2).slice(0, 80)}`); }
          }
          if (!why.length) items = [...items, { ...plan.input, id, status: 'yellow', updatedAt: now.toISOString(), updatedBy: 'land-graph' } as ChecklistItem];
        }
        if (!why.length && !d.dry) { try { d.attach(cl.version, id, pr.number); } catch (e) { why.push(`attach: ${String(e).slice(0, 80)}`); } }
        if (!why.length) {
          row.action = 'auto-cell'; row.cells = [id];
          if (same) row.basis = `same-shape:${same.id}`;
          else if (plan?.kind === 'register') { row.basis = `${plan.idFrom},owner:${plan.ownerFrom}`; autoNew++; }
          items = items.map(i => (i.id === id ? { ...i, evidence: `${i.evidence ? `${i.evidence}\n` : ''}#${pr.number}` } : i));
          if (!mine && !same && plan?.kind === 'register') {
            const line = `[land-graph · auto-cell] #${pr.number} «${pr.title.slice(0, 70)}» had no ${cl.version} cell → registered ${id} (owner ${plan.input.owner} · ${plan.input.priority} · evidence #${pr.number}) — 판정 집사 signs it on its next wake`;
            if (!d.dry) d.post(policy.digest.to, line);
            posted.push(`${policy.digest.to} ${line}`);
          }
        } else if (!d.dry) { row.action = 'attach-failed'; row.why = why.join(' · '); }
      } else if (plan?.kind === 'skip') row.why = `auto-cell skipped: ${plan.why}`;
    } else if ((m.action === 'unmatched' || m.action === 'unregistered') && policyError) row.why = `auto-cell policy: ${policyError}`;
    const waiting = items.find(i => i.source === `PR #${pr.number}` && i.body?.includes(WAITING_ROWS));
    if (waiting) await tryRows(pr, waiting);
    if ((row.action === 'unmatched' || row.action === 'unregistered') && !seen) unmatched.push(row); // a backfill never re-posts
    rows.push(row);
    if (!d.dry) {
      appendFileSync(rowsPath(d.stateRoot), JSON.stringify({ at: now.toISOString(), version: cl.version, ...row }) + '\n');
      if (row.action !== 'attach-failed') st.done[String(pr.number)] = pr.mergedAt;
      if (!d.since && (!st.cursor || pr.mergedAt > st.cursor)) st.cursor = pr.mergedAt;
      writeState(d.stateRoot, st);
    }
  }
  // LANDED-CELLS-LINKED-FIRST: every merge is linked before any cell is judged. The judge's facts alone cost more than the whole budget:
  // on 12-25 it ran after the first link of each sweep, five merges were linked in a day, and landed cells had no number to be measured by.
  // It comes after durable evidence and a checkpoint, so a killed judge cannot replay a link.
  for (const { id, owner, row } of toJudge) {
    if (performance.now() - startedMs >= budgetMs) break;
    const v = (() => { try { return d.doneWhen?.(cl.version, id) ?? null; } catch { return null; } })();
    if (v?.kind === 'missing') {
      const line = `[land-graph · cell] #${row.pr} merged → ${id} cites it · not green yet: ${v.missing.join(' · ').slice(0, 220)} — fill it and 판정 집사 signs on its next wake`;
      d.post(owner, line);
      posted.push(`${owner} ${line}`);
      (row.notified ??= []).push(owner);
    }
  }
  // One line per unmatched merge into the OP digest (land-graph is a machine sender → folded into the 30-min digest).
  for (const r of unmatched) {
    const pr = merged.find(p => p.number === r.pr)!;
    const line = r.action === 'unregistered'
      ? `[land-graph · no cell] #${r.pr} «${pr.title.slice(0, 70)}» names ${r.unknown!.slice(0, 3).join(', ')} — not a ${cl.version} cell: register it (eln release checklist add) or fix the 칸: line`
      : `[land-graph · no cell] #${r.pr} «${pr.title.slice(0, 70)}» merged with no ${cl.version} cell — add «칸: <ID>» or cite it: eln release checklist evidence add <ID> --version ${cl.version} '#${r.pr}'`;
    if (!d.dry) d.post('OP', line);
    posted.push(`OP ${line}`);
  }
  if (!d.dry) {
    const cut = now.getTime() - KEEP_DONE_MS;
    for (const [k, at] of Object.entries(st.done)) if (Date.parse(at) < cut) delete st.done[k];
    writeState(d.stateRoot, st);
  }
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.action] = (counts[r.action] ?? 0) + 1;
  return { version: cl.version, since, scanned: merged.length, rows, counts, posted, ...(deferred ? { deferred } : {}) };
}

type StoredSweepRow = SweepRow & { at: string; version: string };
const sweepTailCache = new Map<string, TailCursor<StoredSweepRow>>();
const decodeSweepRow = (line: string): StoredSweepRow | null => {
  if (!line.trim()) return null;
  try { return JSON.parse(line) as StoredSweepRow; } catch { return null; }
};

export function readSweepRows(stateRoot: string): Array<SweepRow & { at: string; version: string }> {
  return readJsonlTailCached(sweepTailCache, rowsPath(stateRoot), { decode: decodeSweepRow, decodeTrailing: decodeSweepRow }).rows.slice();
}

export function formatSweep(r: SweepReport): string {
  if (r.error) return `cell-link: ${r.error}`;
  const c = Object.entries(r.counts).map(([k, v]) => `${k} ${v}`).join(' · ') || 'nothing new';
  return [`cell-link ${r.version} since ${r.since.slice(0, 16)}Z · merged ${r.scanned} · ${c}${r.deferred ? ` · deferred ${r.deferred} (budget · next wake)` : ''}`,
    ...r.rows.map(x => `  #${x.pr} ${x.action}${x.cells.length ? ` ${x.cells.join(',')}` : ''}${x.basis ? ` (${x.basis})` : ''}${x.unknown?.length ? ` unknown ${x.unknown.join(',')}` : ''}${x.why ? ` · ${x.why}` : ''}`)].join('\n');
}

/** JUDGE-GREEN-PR-BINDING: the cells each merged PR's own post-merge sweep bound it to — `auto-cell` rows and `attach` rows
 *  whose basis is not the «칸» line (title · branch · files · named — the «칸» line is re-read from the PR body itself).
 *  `linked` rows are NOT a binding: they only say some cell's evidence already mentioned the PR. Pure. */
export function pipelineCellsByPr(rows: ReadonlyArray<Pick<SweepRow, 'pr' | 'action' | 'cells' | 'basis'>>): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const r of rows) {
    const bases = (r.basis ?? '').split(',').map(b => b.trim()).filter(Boolean);
    if (r.action !== 'auto-cell' && !(r.action === 'attach' && bases.length && !bases.includes('cell-ref'))) continue;
    out.set(r.pr, [...new Set([...(out.get(r.pr) ?? []), ...r.cells])]);
  }
  return out;
}
