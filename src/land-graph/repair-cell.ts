/**
 * LAND-REPAIR-CELL-AUTO (OP 12-03): refused PRs whose finisher path is exhausted become hand-pullable board cells.
 * S: ~110 open PRs sit refused while 23+ hands are idle (owner_action_ratio 47%). The land graph's last word on a dead end
 *    (autofix «not mechanical» · smart-merge conflict / LLM capsule unresolved · finisher pregate failed) and on the classes
 *    with no finisher kind at all (ratchet-preflight · test-interference · tsc · baseline-failing-focused …) is a card —
 *    an incident mail to the author seat, usually a hand that is gone.
 * C: `eln work next` only hands out board cells; nothing turns that card into a cell, so no idle hand ever sees the PR.
 * Q: how does a dead-end refusal reach a hand without a coordinator writing the cell by hand?
 * A: each tick, {@link planRepairCells} picks the refused PRs whose class is in the policy list AND (no finisher kind owns the
 *    refusal · or this head's finisher job ended failed / conflict), skipping drafts · forks · PRs with a running / resolving
 *    finisher job · PRs that already have their cell — and the tick registers one `LAND-REPAIR-<PR>` cell (P0 · code · owner =
 *    the policy's coordinator → a hand claims it as WRITER) on the current board (live only; plan / shadow report would-add).
 *    The cell cites #PR (source · body · done), so the post-merge cell-link sweep links it when the PR lands.
 * 세 얼굴: 관측 = TickResult.repairCells (added · would-add · add-failed · skipped with why) / 판단 근거 = refusal class ⊕
 *          finisher book state of this head ⊕ the board's ids / 수복과 인계 = the cell is the hand-off; an add failure is
 *          reported and retried next tick (idempotent on the id).
 * Policy values live in graphs/loop-agents/land-steward/repair-cell.yaml (YAML-SYSTEM).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { GoalContract } from '../kit/goal-contract/index.js';
import type { ChecklistAddInput } from '../release-loop/checklist.js';
import type { FinishJob } from './finisher.js';
import type { PrInfo, TickResult } from './land-graph.js';
import { CLOSE_PROPOSAL_ACTION } from './conflict-route.js';

export interface RepairCellPolicy {
  perTickMax: number;
  cell: { idPrefix: string; priority: 'P0' | 'P1' | 'P2'; dispatchKind: 'code' | 'ops' | 'measure' | 'decision' | 'umbrella'; owner: string };
  /** refusal class → prescription line. */
  classes: Record<string, string>;
}

export const repairCellPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'loop-agents', 'land-steward', 'repair-cell.yaml');

const SEAT = /^[A-Z][A-Z0-9]{1,7}(?:-[0-9]{1,8})?$/u;
const CLS = /^[a-z][a-z0-9-]{1,40}$/u;
const PREFIX = /^[A-Z][A-Z0-9-]{1,30}-$/u;
const bad = (m: string): never => { throw new Error(`repair-cell policy: ${m}`); };

/** Parse + validate the policy text (pure). Missing or malformed values throw — a broken policy is loud, never defaulted. */
export function parseRepairCellPolicy(text: string): RepairCellPolicy {
  const y = parse(text) as Record<string, unknown> | null;
  if (!y || typeof y !== 'object') return bad('empty or not a mapping');
  const max = y.per_tick_max;
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1) bad('per_tick_max must be a positive integer');
  const c = y.cell as Record<string, unknown> | undefined;
  if (!c || typeof c !== 'object') return bad('cell must be a mapping');
  if (typeof c.id_prefix !== 'string' || !PREFIX.test(c.id_prefix)) bad('cell.id_prefix must be UPPER-KEBAB ending in «-» (e.g. LAND-REPAIR-)');
  if (!['P0', 'P1', 'P2'].includes(c.priority as string)) bad('cell.priority must be P0|P1|P2');
  if (!['code', 'ops', 'measure', 'decision', 'umbrella'].includes(c.dispatch_kind as string)) bad('cell.dispatch_kind must be code|ops|measure|decision|umbrella');
  if (typeof c.owner !== 'string' || !SEAT.test(c.owner)) bad('cell.owner must be a seat name (e.g. OP)');
  const cl = y.classes as Record<string, unknown> | undefined;
  if (!cl || typeof cl !== 'object' || Array.isArray(cl) || !Object.keys(cl).length) return bad('classes must be a non-empty mapping class → prescription');
  const classes: Record<string, string> = {};
  for (const [k, v] of Object.entries(cl)) {
    if (!CLS.test(k)) bad(`classes.${k}: not a refusal class name (kebab-case)`);
    if (typeof v !== 'string' || !v.trim()) bad(`classes.${k}: prescription must be a non-empty string`);
    classes[k] = (v as string).trim();
  }
  return {
    perTickMax: max as number,
    cell: { idPrefix: c.id_prefix as string, priority: c.priority as RepairCellPolicy['cell']['priority'], dispatchKind: c.dispatch_kind as RepairCellPolicy['cell']['dispatchKind'], owner: c.owner as string },
    classes,
  };
}

export function loadRepairCellPolicy(path = repairCellPolicyPath()): RepairCellPolicy {
  if (!existsSync(path)) throw new Error(`repair-cell policy missing: ${path}`);
  return parseRepairCellPolicy(readFileSync(path, 'utf8'));
}

/** One refused decision of this tick. `finisher` = the finisher kind that owns the refusal (decision next «finisher <kind>») · null = none.
 *  `rework` = a repair-lane `skip · merge-conflict` verdict (semantic conflict · «the author reworks») — no finisher runs on that head. */
export interface RefusedPr { pr: PrInfo; cls: string; why: string; finisher: string | null; rework?: boolean }

export type RepairCellPlan =
  | { pr: number; kind: 'add'; id: string; input: ChecklistAddInput; deadEnd: string }
  | { pr: number; kind: 'skip'; why: string };

const DEAD: ReadonlySet<FinishJob['state']> = new Set(['failed', 'conflict']);
const LIVE: ReadonlySet<FinishJob['state']> = new Set(['running', 'resolving']);

/**
 * Which refused PRs get a repair cell this tick (pure). `jobs` = the finisher book's jobs · `ids` = the current board's cell ids.
 * Every PR that matched a policy class comes back as `add` (≤ perTickMax) or `skip` with the reason; unlisted classes are omitted.
 */
export function planRepairCells(refused: readonly RefusedPr[], jobs: readonly FinishJob[], ids: ReadonlySet<string>, p: RepairCellPolicy): RepairCellPlan[] {
  const out: RepairCellPlan[] = [];
  const seen = new Set<number>();
  let adds = 0;
  for (const r of refused) {
    const { pr } = r;
    if (seen.has(pr.number)) continue;
    const rx = p.classes[r.cls];
    if (rx === undefined) continue;
    seen.add(pr.number);
    const id = `${p.cell.idPrefix}${pr.number}`;
    if (ids.has(id)) { out.push({ pr: pr.number, kind: 'skip', why: `${id} already on the board` }); continue; }
    if (pr.state !== 'OPEN') { out.push({ pr: pr.number, kind: 'skip', why: `PR ${pr.state.toLowerCase()}` }); continue; }
    if (pr.draft) { out.push({ pr: pr.number, kind: 'skip', why: 'draft' }); continue; }
    if (pr.crossRepo) { out.push({ pr: pr.number, kind: 'skip', why: 'cross-repo head (no hand can push there)' }); continue; }
    const mine = jobs.filter(j => j.pr === pr.number);
    const live = mine.find(j => LIVE.has(j.state));
    if (live) { out.push({ pr: pr.number, kind: 'skip', why: `finisher ${live.kind} ${live.state}` }); continue; }
    const dead = mine.filter(j => j.head === pr.head && DEAD.has(j.state));
    if (r.finisher && !dead.length) { out.push({ pr: pr.number, kind: 'skip', why: `finisher ${r.finisher} owns it` }); continue; }
    if (adds >= p.perTickMax) { out.push({ pr: pr.number, kind: 'skip', why: `per_tick_max ${p.perTickMax} reached` }); continue; }
    adds++;
    const deadEnd = dead.length ? dead.map(j => `${j.kind} ${j.state}: ${(j.why ?? '').slice(0, 200)}`).join(' · ')
      : r.rework ? `repair lane rework verdict (${r.cls}) · the author is the only repairer` : `no finisher kind for ${r.cls}`;
    const h12 = pr.head.slice(0, 12);
    const body = [
      `PR: #${pr.number} «${pr.title.trim()}»`,
      `branch: ${pr.headRef ?? '?'} · head: ${h12} · author: ${pr.author || '?'}`,
      `refusal: ${r.cls} — ${r.why.slice(0, 400)}`,
      `finisher: ${deadEnd}`,
      `prescription: ${rx}`,
      `next: check out ${pr.headRef ?? `pull/${pr.number}/head`}, fix, push → pregate light → gh pr ready · the land graph lands it`,
      `Auto-registered by the land steward (LAND-REPAIR-CELL-AUTO): the finisher path is exhausted for this head.`,
    ].join('\n');
    out.push({
      pr: pr.number, kind: 'add', id, deadEnd,
      input: { id, title: `land repair #${pr.number}: ${r.cls} — ${pr.title.trim()}`.slice(0, 160), owner: p.cell.owner, priority: p.cell.priority, dispatchKind: p.cell.dispatchKind, body,
        doneCriterion: `#${pr.number} merged or obsolete-closed, or a new head has a green same-head receipt and is no longer refused for ${r.cls}`, source: `PR #${pr.number}`,
        contract: repairCellContract(id, pr.number, r.cls) },
    });
  }
  return out;
}

/**
 * CONFLICT-REWORK-AUTO-DISPATCH (OP 12-09 21:3x · LAND-30 funnel): every LAND-REPAIR cell carries a complete goal-contract@1.
 * S: 158 open PRs sat «semantic conflict — the author reworks» (53 of them with a same-head GREEN receipt) while the authors
 *    (hands · capsules) were gone. The repair-cell pass planned their cells every tick, and every add died at the cell door:
 *    «principles-lint core-edge-proof @cell-door · Incomplete contract: sim, edges, universe» — so no cell, no fleet goal
 *    (fleet-conductor.yaml `LAND-REPAIR-` = kind land-repair, the capsule works on the PR branch), no hand, ever.
 * A: the generator writes the contract the door asks for (same shape as the gate-timeout owner cell): the core, the edge and
 *    the synthetic event all name the cell's planned proof scene `supervisors/GOAL-LAND-REPAIR-<PR>-PROOF` (status new — the
 *    repairing hand writes it, or the cell-link sweep closes the cell when the PR lands). A planned scene never runs green
 *    before the repair, so the cell cannot settle on paper.
 * 세 얼굴: 관측 = TickResult.repairCells `added` (was `add-failed`) / 판단 근거 = the cell door accepting the contract /
 *          수복과 인계 = the LAND-REPAIR cell → fleet conductor land-repair goal on the PR branch → pregate → the train.
 */
export function repairCellContract(id: string, pr: number, cls: string): GoalContract {
  const scene = { kind: 'sim' as const, ref: `supervisors/GOAL-${id}-PROOF`, status: 'new' as const };
  return {
    contract: 'goal-contract@1',
    core: [{ id: 'C1', claim: `#${pr} merges origin/main keeping both behaviours and is no longer refused for ${cls}`, security4: 'none', proof: scene }],
    sim: { device: 'supervisors', status: 'exists' },
    edges: [{ id: 'E1', case: `The merged head of #${pr} still conflicts or turns red on main's new definitions`, expect: 'pinned', proof: scene }],
    universe: [{ id: 'U1', universe: 'test', event: `A land tick reads #${pr}'s repaired head with a green same-head receipt`, proof: scene }],
  };
}

/** The land tick's port (LandDeps.repairCell): policy · the current board's ids · `checklist add` (live only) — `reuse` = the id
 *  already lives on another board: re-register it on this board (`--allow-duplicate-id`), the old board keeps its history row. */
export interface RepairCellDeps { policy(): RepairCellPolicy; board(): { version: string; ids: ReadonlySet<string> } | null; add(version: string, input: ChecklistAddInput, o?: { reuse?: boolean }): void;
  /** LAND-REFUSAL-SELF-HEAL ④: the red line of a PREGATE-RED step (receipt dir · step) for the cell body · null = unreadable. */
  redLine?(dir: string, step: string): string | null }
/** TickResult.repairCells — added · would-add · add-failed · skip with why · error = policy / board unreadable. */
export interface RepairCellTick { version?: string; outcomes: Array<{ pr: number; id?: string; action: 'added' | 'reused' | 'would-add' | 'add-failed' | 'skip'; why: string }>; error?: string }

/** The checklist door's cross-board collision («다른 판에 이미 있는 칸» · addItem without --allow-duplicate-id). */
const OTHER_BOARD = /다른 판에 이미 있는 칸|already (?:exists )?on another board/u;

/** LAND-REPAIR-CELL-AUTO: plan this tick's repair cells and (live) register them · every failure is reported, never thrown. */
export function repairCellPass(rc: RepairCellDeps, decisions: TickResult['decisions'], prs: ReadonlyMap<number, PrInfo>, jobs: readonly FinishJob[], live: boolean, red?: ReadonlyMap<number, { dir: string; steps: readonly string[] }>): RepairCellTick {
  let policy: RepairCellPolicy;
  let board: { version: string; ids: ReadonlySet<string> } | null;
  try { policy = rc.policy(); } catch (e) { return { outcomes: [], error: `policy unreadable: ${String(e).slice(0, 200)}` }; }
  try { board = rc.board(); } catch (e) { return { outcomes: [], error: `board unreadable: ${String(e).slice(0, 200)}` }; }
  if (!board) return { outcomes: [], error: 'no current board' };
  const refused: RefusedPr[] = [];
  for (const x of decisions) {
    const pr = prs.get(x.pr);
    // CONFLICT-REWORK-SKIP-VERDICT: the repair lane's rework verdict is `skip · merge-conflict` (not `refuse`) — it is read here
    // like a refusal. Only the PR's CURRENT head counts (a newer head is re-decided) · closed / merged PRs are skipped by the plan.
    if (x.action === 'land' || !x.cls || !pr || pr.head !== x.head) continue;
    // LAND-AUTOFIX-ON-MERGE-CONFLICT: an old PR with many conflicting files got a close-proposal card instead of a hand's cell.
    if (x.next?.action === CLOSE_PROPOSAL_ACTION) continue;
    const fin = x.next?.owner === 'land-graph' && x.next.action.startsWith('finisher ') ? x.next.action.slice('finisher '.length).split(' ')[0]! : null;
    // LAND-REFUSAL-SELF-HEAL ④: a pregate RED goes to the fleet repair capsule with the red line itself, not only the step name.
    const r = x.cls === 'pregate-red' ? red?.get(x.pr) : undefined;
    const lines = r && rc.redLine ? r.steps.flatMap(s => { try { const l = rc.redLine!(r.dir, s); return l ? [`${s}: ${l}`] : []; } catch { return []; } }) : [];
    // CONFLICT-REWORK-CLS-GAPS: tsc-preflight and content-vanished are the same shape — a repair-lane skip the author owns,
    // with no finisher job. Without this flag the plan says «no finisher kind» and hides which skip it was.
    const rework = x.action === 'skip' && (x.cls === 'merge-conflict' || x.cls === 'tsc-preflight' || x.cls === 'content-vanished') && x.next?.owner === 'author';
    refused.push({ pr, cls: x.cls, why: lines.length ? `${x.why} · red line ${lines.join(' · ')} · receipt ${r!.dir}` : x.why, finisher: fin, ...(rework ? { rework } : {}) });
  }
  const outcomes: RepairCellTick['outcomes'] = [];
  for (const p of planRepairCells(refused, jobs, board.ids, policy)) {
    if (p.kind === 'skip') { outcomes.push({ pr: p.pr, action: 'skip', why: p.why }); continue; }
    if (!live) { outcomes.push({ pr: p.pr, id: p.id, action: 'would-add', why: p.deadEnd }); continue; }
    try { rc.add(board.version, p.input); outcomes.push({ pr: p.pr, id: p.id, action: 'added', why: p.deadEnd }); }
    catch (e) {
      // CONFLICT-REWORK-SKIP-VERDICT: the id lives on another board (an older release's cell for this PR) — reuse the id on the
      // current board instead of failing every tick (12-10 01:48: «#43271 다른 판에 이미 있는 칸» ate a slot each tick).
      if (!OTHER_BOARD.test(String(e))) { outcomes.push({ pr: p.pr, id: p.id, action: 'add-failed', why: String(e).slice(0, 200) }); continue; }
      try { rc.add(board.version, p.input, { reuse: true }); outcomes.push({ pr: p.pr, id: p.id, action: 'reused', why: `id on another board — re-registered on ${board.version} · ${p.deadEnd}`.slice(0, 300) }); }
      catch (e2) { outcomes.push({ pr: p.pr, id: p.id, action: 'add-failed', why: String(e2).slice(0, 200) }); }
    }
  }
  return { version: board.version, outcomes };
}
