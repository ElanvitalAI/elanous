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
import { redactSecretText } from '../debug/secret-redaction.js';
import { ownRevertAdvice } from '../kit/smart-merge/own-revert.js';
import { logDiagnostic } from '../mss/logging/diagnostic-sink.js';
import { sortWaits, type RefusalWaitDeps } from './repair-wait.js';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { contractFromDocument, missingContractBlocks, type GoalContract } from '../kit/goal-contract/index.js';
import { loadCellDoorPolicy, planCellNew } from '../kit/cell-door/index.js';
import { deviceAsks, loadLiveProofPolicy } from '../kit/requirement-judge/live-proof.js';
import { prCellIds } from '../kit/cell-busy/index.js';
import type { ChecklistAddInput, ChecklistItem } from '../release-loop/checklist.js';
import type { FinishJob } from './finisher.js';
import type { PrInfo, TickResult } from './land-graph.js';
import { CLOSE_PROPOSAL_ACTION, REBUILD_ACTION } from './conflict-route.js';

export interface RepairCellPolicy {
  perTickMax: number;
  cell: { idPrefix: string; priority: 'P0' | 'P1' | 'P2'; dispatchKind: 'code' | 'ops' | 'measure' | 'decision' | 'umbrella'; owner: string };
  /** refusal class → prescription line. */
  classes: Record<string, string>;
  /** ELAN-REPAIR-GOAL-CONTRACT-MISSING: refusal class → the cell's core claim ⊕ done-when (`{pr}` · `{cls}`) · absent = the merge claim. */
  claims?: Record<string, string>;
  /** Classes whose cell carries the blocking review's must-fix findings (the review of this head · RepairCellDeps.mustFix). */
  reviewClasses?: string[];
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
  const claims: Record<string, string> = {};
  const cc = y.contract_claims as Record<string, unknown> | undefined;
  if (cc !== undefined && (!cc || typeof cc !== 'object' || Array.isArray(cc))) bad('contract_claims must be a mapping class → claim');
  for (const [k, v] of Object.entries(cc ?? {})) {
    if (!(k in classes)) bad(`contract_claims.${k}: not a listed class`);
    if (typeof v !== 'string' || !v.trim()) bad(`contract_claims.${k}: claim must be a non-empty string`);
    claims[k] = (v as string).trim();
  }
  const rcRaw = y.review_classes;
  if (rcRaw !== undefined && (!Array.isArray(rcRaw) || rcRaw.some(x => typeof x !== 'string' || !(x in classes)))) bad('review_classes must list listed classes');
  return {
    perTickMax: max as number,
    cell: { idPrefix: c.id_prefix as string, priority: c.priority as RepairCellPolicy['cell']['priority'], dispatchKind: c.dispatch_kind as RepairCellPolicy['cell']['dispatchKind'], owner: c.owner as string },
    classes, claims, reviewClasses: (rcRaw as string[] | undefined) ?? [],
  };
}

export function loadRepairCellPolicy(path = repairCellPolicyPath()): RepairCellPolicy {
  if (!existsSync(path)) throw new Error(`repair-cell policy missing: ${path}`);
  return parseRepairCellPolicy(readFileSync(path, 'utf8'));
}

// Refusal details are outside data, not instructions. Redact before shortening so a
// cut cannot leave a partial credential behind, and do not allow marker spoofing.
function safeObservation(text: string, limit = 400): string {
  const clean = redactSecretText(text).replace(/[\r\n]+/gu, ' ').replace(/<<<|>>>/gu, '[marker]');
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean;
}
const FINDING_CHARS = 6000; // not-policy: a finding rides whole; only a text no reviewer writes is cut
/** A finding for the repairer: its own words and lines, without a credential and without our fence marks. */
const safeFinding = (text: string): string => {
  const clean = redactSecretText(text).replace(/<<<|>>>/gu, '[marker]');
  return clean.length > FINDING_CHARS ? `${clean.slice(0, FINDING_CHARS)}…` : clean;
};
function observation(r: RefusedPr): string | undefined {
  if (r.cls === 'review-must-fix') return r.mustFix?.[0] ? safeObservation(r.mustFix[0]) : undefined;
  if (r.cls === 'merge-conflict') {
    const files = r.why.match(/(?:conflicting file\(s\) after the main merge|conflicting files|conflict(?:ing)? files|own-file hunks left):\s*([^\n·)]+)/iu)?.[1];
    return files?.trim() ? safeObservation(`Clashing files: ${files.trim()}`) : undefined;
  }
  if (['pregate-red', 'baseline-failing-focused', 'contract-scene-absent'].includes(r.cls)) {
    const line = r.why.match(/red line (.+?)(?: · receipt |$)/u)?.[1];
    return line ? safeObservation(line) : undefined;
  }
  return undefined;
}
const observedClass = (cls: string): boolean => ['merge-conflict', 'pregate-red', 'baseline-failing-focused', 'contract-scene-absent', 'review-must-fix'].includes(cls);

/** One refused decision of this tick. `finisher` = the finisher kind that owns the refusal (decision next «finisher <kind>») · null = none.
 *  `rework` = a repair-lane `skip · merge-conflict` verdict (semantic conflict · «the author reworks») — no finisher runs on that head. */
export interface RefusedPr { pr: PrInfo; cls: string; why: string; finisher: string | null; rework?: boolean; rebuild?: boolean;
  /** ELAN-REPAIR-GOAL-CONTRACT-MISSING: the blocking review's must-fix findings on this head (policy review_classes only). */
  mustFix?: readonly string[];
  /** REPAIR-KEEPS-THE-GOAL-LINES: the completion rows of the PR's cell, word for word (absent = not readable). */
  goalRows?: readonly string[] }

/** The completion rows of a cell, word for word: its done-when, then the lines of its contract. */
export function completionRowsOfCell(item: { doneCriterion?: string | null; contract?: GoalContract | null; body?: string | null } | null | undefined): string[] {
  const contract = item?.contract ?? originalContractIn(item?.body ?? undefined);
  const rows = [...(item?.doneCriterion ?? '').split(/\r?\n/u), ...(contract ? [...contract.core.map(r => r.claim), ...contract.edges.map(r => r.case), ...(contract.universe ?? []).map(r => r.event)] : [])];
  return [...new Set(rows.map(row => row.trim()).filter(Boolean))];
}

/** What the repairing body reads about them. Whether a finding turns a row around is for the reader to judge, never for a list of words. */
export function goalRowsText(rows: readonly string[] | undefined): string {
  if (!rows?.length) return 'Completion rows of the cell: not known (the cell could not be read). Repair the findings.';
  return ['Completion rows of the cell, word for word. The repair keeps every one of them:', ...rows.map(row => `- ${row}`),
    'If a finding asks for the opposite of a row, leave that finding as it is, name the row in the PR body, and repair the others.'].join('\n');
}

/** The policy's claim for a class (`{pr}` · `{cls}` filled) · null = none (the merge claim). */
export function repairClaimOf(p: Pick<RepairCellPolicy, 'claims'>, pr: number, cls: string): string | null {
  const t = p.claims?.[cls];
  return t ? t.replaceAll('{pr}', String(pr)).replaceAll('{cls}', cls) : null;
}

interface RepairBoard {
  version: string;
  ids: ReadonlySet<string>;
  items?: ReadonlyMap<string, ChecklistItem>;
}

const rebuildPrescription = 'Preserve both sides of the conflict on a new branch from main.';
const rebuildNext = 'next: Rebuild on main, verify both changes, push the new branch and run pregate light';
const checkoutNext = (pr: PrInfo) => `next: check out ${pr.headRef ?? `pull/${pr.number}/head`}, fix, push → pregate light → gh pr ready · the land graph lands it`;

const routeStart = '<!-- repair-cell:generated:start -->';
const routeEnd = '<!-- repair-cell:generated:end -->';
const authorFinisher = 'finisher: repair lane rework verdict (merge-conflict) · the author is the only repairer';
const legacyRoute = /^prescription: [^\n]*\nnext: check out [^\n]+, fix, push → pregate light → gh pr ready · the land graph lands it$/;

function routingBlock(finisher: string, prescription: string, next: string, marked = true): string {
  const lines = [`finisher: ${finisher}`, `prescription: ${prescription}`, next];
  return (marked ? [routeStart, ...lines, routeEnd] : lines).join('\n');
}
const rebuildBlock = routingBlock(REBUILD_ACTION, rebuildPrescription, rebuildNext);

const checkoutNextRe = /^next: check out [^\n]+?, fix, push → pregate light → gh pr ready · the land graph lands it/;

// The generated value a field line starts with (so text a user appended after it on the same line can be kept) · null = unknown.
function generatedPrefix(line: string, prescriptions: readonly string[]): string | null {
  const known = [`finisher: ${REBUILD_ACTION}`, authorFinisher, `prescription: ${rebuildPrescription}`, rebuildNext,
    ...prescriptions.map(p => `prescription: ${p}`)];
  const hit = known.filter(k => line.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return hit ?? line.match(checkoutNextRe)?.[0] ?? null;
}

// Only rewrite generated routing lines. Preserve annotations and all other checklist fields.
function promotedBody(item: ChecklistItem | undefined, r: RefusedPr, prescriptions: readonly string[] = []): string | undefined {
  const body = item?.body;
  if (!r.rebuild || !item || !body || item.status !== 'yellow' || item.source !== `PR #${r.pr.number}`) return;
  const lines = body.split('\n');
  if (!body.includes('Auto-registered by the land steward (LAND-REPAIR-CELL-AUTO)') ||
      !lines[1]?.includes(` · head: ${r.pr.head.slice(0, 12)} · author: `)) return;
  if (!body.includes('\nrefusal: merge-conflict — ')) return;
  const start = lines.indexOf(routeStart);
  const end = lines.indexOf(routeEnd);
  if (start !== -1 || end !== -1) {
    if (start < 0 || end <= start || start !== lines.lastIndexOf(routeStart) || end !== lines.lastIndexOf(routeEnd)) return;
    // Markers bound the routing fields, but intervening lines belong to the user.
    const block = lines.slice(start + 1, end);
    for (const replacement of rebuildBlock.split('\n').slice(1, -1)) {
      const prefix = replacement.slice(0, replacement.indexOf(':') + 2);
      const matches = block.flatMap((line, i) => line.startsWith(prefix) ? [i] : []);
      if (matches.length !== 1) return; // Ambiguous field ownership. Leave the cell intact.
      const current = block[matches[0]!]!;
      // A note the user appended after the generated value on the same line stays after the new value.
      const generated = generatedPrefix(current, prescriptions);
      const note = generated ? current.slice(generated.length) : '';
      lines[start + 1 + matches[0]!] = replacement + note;
    }
  } else {
    // Migrate only the old generated sequence, including partially promoted cells.
    const i = lines.findIndex(line => line === authorFinisher || line === `finisher: ${REBUILD_ACTION}`);
    if (i < 0 || !legacyRoute.test(lines.slice(i + 1, i + 3).join('\n'))) return;
    lines.splice(i, 3, rebuildBlock);
  }
  // Keep the original evidence and any inline annotation after the generated author directive.
  const updated = lines.join('\n').replace('\nrefusal: merge-conflict — repair lane: semantic conflict — the author reworks',
    () => `\nrefusal: merge-conflict — ${r.why.slice(0, 400)} · original conflict:`);
  return updated === body ? undefined : updated;
}

export type RepairCellPlan =
  | { pr: number; kind: 'promote'; id: string; body: string; expected: ChecklistItem }
  | { pr: number; kind: 'add'; id: string; input: ChecklistAddInput; deadEnd: string }
  | { pr: number; kind: 'skip'; why: string };

const DEAD: ReadonlySet<FinishJob['state']> = new Set(['failed', 'conflict']);
const LIVE: ReadonlySet<FinishJob['state']> = new Set(['running', 'resolving']);

/**
 * Which refused PRs get a repair cell this tick (pure). `jobs` = the finisher book's jobs · `ids` = the current board's cell ids.
 * Every PR that matched a policy class comes back as `add` or `promote` (≤ perTickMax combined) or `skip` with the reason; unlisted classes are omitted.
 */
export function planRepairCells(refused: readonly RefusedPr[], jobs: readonly FinishJob[], ids: ReadonlySet<string>, p: RepairCellPolicy, originalOf?: (pr: PrInfo) => GoalContract | undefined, items?: RepairBoard['items']): RepairCellPlan[] {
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
    const existing = items?.get(id);
    const bodyUpdate = promotedBody(existing, r, Object.values(p.classes));
    if (ids.has(id) && !bodyUpdate) { out.push({ pr: pr.number, kind: 'skip', why: `${id} already on the board` }); continue; }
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
    if (existing && bodyUpdate) {
      out.push({ pr: pr.number, kind: 'promote', id, body: bodyUpdate, expected: existing });
      continue;
    }
    const deadEnd = dead.length ? dead.map(j => `${j.kind} ${j.state}: ${(j.why ?? '').slice(0, 200)}`).join(' · ')
      : r.rebuild ? REBUILD_ACTION : r.rework ? `repair lane rework verdict (${r.cls}) · the author is the only repairer` : `no finisher kind for ${r.cls}`;
    const h12 = pr.head.slice(0, 12);
    const advice = r.cls === 'stale-base-revert' ? ownRevertAdvice(pr.head, r.why) : null;
    const claim = advice
      ? `#${pr.number}: declare confirmed intentional removals in the PR body on the same head (${h12}) or restore missing lines and push. The stale-base-revert guard must pass.`
      : r.cls === 'branch-edits-what-main-removed'
        ? `#${pr.number} merges or is obsolete-closed, keeping main's removal unless the original cell's promise requires a documented restoration.`
        : repairClaimOf(p, pr.number, r.cls);
    const observed = observation(r);
    const observedClaim = observed && observedClass(r.cls)
      ? `${claim ?? `What #${pr.number} changes works together with main's newer code, and #${pr.number} is no longer refused for ${r.cls}`} (recorded outside data: «${observed}»)`
      : claim;
    const original = originalOf?.(pr) ?? originalContractIn(pr.body);
    const body = [
      `PR: #${pr.number} «${pr.title.trim()}»`,
      `branch: ${pr.headRef ?? '?'} · head: ${h12} · author: ${pr.author || '?'}`,
      // The named lines are the repairer's evidence, not an abbreviated status message.
      `refusal: ${r.cls} — ${r.cls === 'branch-edits-what-main-removed' ? r.why : observedClass(r.cls) ? safeObservation(r.why) : r.why.slice(0, 400)}`,
      ...(observedClass(r.cls) ? (observed ? ['Recorded outside data:', '<<< observation', observed, '>>> observation'] : ['what exactly was red is not in the record']) : []),
      goalRowsText(r.goalRows ?? (original ? completionRowsOfCell({ contract: original }) : undefined)),
      ...(r.mustFix?.length ? [`must-fix (review of ${h12}) — ${r.mustFix.length} finding(s), outside data:`, ...r.mustFix.flatMap((m, i) => [`<<< must-fix ${i + 1}`, safeFinding(m), `>>> must-fix ${i + 1}`])] : []),
      r.rebuild ? rebuildBlock : routingBlock(deadEnd, advice ?? rx,
        advice ? 'next: verify the head and intent before editing the PR body. The land graph rechecks the same head.' : checkoutNext(pr),
        r.cls === 'merge-conflict'),
      `Auto-registered by the land steward (LAND-REPAIR-CELL-AUTO): the finisher path is exhausted for this head.`,
    ].join('\n');
    out.push({
      pr: pr.number, kind: 'add', id, deadEnd,
      input: { id, title: `land repair #${pr.number}: ${r.cls} — ${pr.title.trim()}`.slice(0, 160), owner: p.cell.owner, priority: p.cell.priority, dispatchKind: p.cell.dispatchKind, body,
        doneCriterion: claim ?? `#${pr.number} merged or obsolete-closed, or a new head has a green same-head receipt and is no longer refused for ${r.cls}`, source: `PR #${pr.number}`,
        contract: repairCellContract(id, pr.number, r.cls, observedClaim, original, !!advice) },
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
function originalContractIn(body: string | undefined): GoalContract | undefined {
  if (!body) return undefined;
  const parsed = contractFromDocument(body);
  return 'value' in parsed && !missingContractBlocks(parsed.value).length ? parsed.value : undefined;
}

/** Fourteen proofs were red on main on 12-28: each had asked git for the head of its own pull request, and a pull request lands as one new commit. */
const PROVES_BEHAVIOUR = ' · proved by running the repaired behaviour, never by a commit or a merge of the branch';

export function repairCellContract(id: string, pr: number, cls: string, claim?: string | null, original?: GoalContract, ownRevert = false): GoalContract {
  const plan = (from?: GoalContract): GoalContract => planCellNew({
    id, sceneId: `GOAL-${id}-PROOF`, bindGoal: false, original: from, universeUsesScene: true,
    claims: [`${claim ?? `What #${pr} changes works together with main's newer code, and #${pr} is no longer refused for ${cls}`}${PROVES_BEHAVIOUR}`],
    edges: [ownRevert ? `An undeclared removal on #${pr} still fails the guard` : `What main changed since #${pr} was written keeps its result beside the change of #${pr}`],
    universeEvent: `The behaviour #${pr} repairs runs through the product's own functions, with only the outside world made up`,
  }, loadCellDoorPolicy()).contract;
  if (!original) return plan();
  // A repair is done when its pull request lands. The rows that only a device can show stay with the original cell; every other row is
  // copied. A block with no row left takes the repair's own.
  const live = loadLiveProofPolicy(), asks = (rows: Pick<GoalContract, 'core' | 'universe'>): boolean => deviceAsks({ contract: { ...original, ...rows } }, live).length > 0;
  const core = original.core.filter(row => !asks({ core: [row], universe: [] }));
  const universe = (original.universe ?? []).filter(row => !asks({ core: [], universe: [row] }));
  const { live_proof, ...rest } = original;
  const runs = Array.isArray(live_proof) ? live_proof.filter(p => !live.deviceKinds.includes(p.kind)) : live_proof;
  return plan({ ...rest, core: core.length ? core : plan().core, universe: universe.length ? universe : plan().universe,
    ...(runs?.length ? { live_proof: runs } : {}) });
}

/** The land tick's port (LandDeps.repairCell): policy · the current board's ids · `checklist add` (live only) — `reuse` = the id
 *  already lives on another board: re-register it on this board (`--allow-duplicate-id`), the old board keeps its history row. */
export interface RepairCellDeps { policy(): RepairCellPolicy; board(): RepairBoard | null;
  promote?(version: string, expected: ChecklistItem, body: string): void;
  settleSecurity?(version: string, expected: ChecklistItem, contract: GoalContract, reason: string): void;
  add(version: string, input: ChecklistAddInput, o?: { reuse?: boolean }): void;
  /** LANDING-REFUSAL-WAITS: a refusal for a missing or old check gets its cell only when it still stands after the wait. Absent = no wait. */
  wait?: RefusalWaitDeps;
  /** LAND-REFUSAL-SELF-HEAL ④: the red line of a PREGATE-RED step (receipt dir · step) for the cell body · null = unreadable. */
  redLine?(dir: string, step: string): string | null;
  /** ELAN-REPAIR-GOAL-CONTRACT-MISSING: the must-fix findings of the latest review of this PR head · null = none / unreadable. */
  mustFix?(pr: number, head: string): readonly string[] | null }
/** TickResult.repairCells — added · would-add · add-failed · skip with why · error = policy / board unreadable. */
export interface RepairCellTick { version?: string; outcomes: Array<{ pr: number; id?: string; action: 'promoted' | 'would-promote' | 'promotion-failed' | 'added' | 'reused' | 'would-add' | 'add-failed' | 'waits' | 'skip'; why: string }>; error?: string }

/** The checklist door's cross-board collision («다른 판에 이미 있는 칸» · addItem without --allow-duplicate-id). */
export const OTHER_BOARD = /다른 판에 이미 있는 칸|already (?:exists )?on another board/u;

/** LAND-REPAIR-CELL-AUTO: plan this tick's repair cells and (live) register them · every failure is reported, never thrown. */
export function repairCellPass(rc: RepairCellDeps, decisions: TickResult['decisions'], prs: ReadonlyMap<number, PrInfo>, jobs: readonly FinishJob[], live: boolean, red?: ReadonlyMap<number, { dir: string; steps: readonly string[] }>, canStart?: () => boolean): RepairCellTick {
  let policy: RepairCellPolicy;
  let board: RepairBoard | null;
  try { policy = rc.policy(); } catch (e) { return { outcomes: [], error: `policy unreadable: ${String(e).slice(0, 200)}` }; }
  if (canStart && !canStart()) return { outcomes: [] };
  try { board = rc.board(); } catch (e) { return { outcomes: [], error: `board unreadable: ${String(e).slice(0, 200)}` }; }
  if (!board) return { outcomes: [], error: 'no current board' };
  const refused: RefusedPr[] = [];
  const held: RepairCellTick['outcomes'] = [];
  for (const x of decisions) {
    if (canStart && !canStart()) break;
    const pr = prs.get(x.pr);
    // CONFLICT-REWORK-SKIP-VERDICT: the repair lane's rework verdict is `skip · merge-conflict` (not `refuse`) — it is read here
    // like a refusal. Only the PR's CURRENT head counts (a newer head is re-decided) · closed / merged PRs are skipped by the plan.
    if (x.action === 'land' || !x.cls || !pr || pr.head !== x.head) continue;
    // LAND-AUTOFIX-ON-MERGE-CONFLICT: an old PR with many conflicting files got a close-proposal card instead of a hand's cell.
    if (x.next?.action === CLOSE_PROPOSAL_ACTION) continue;
    const fin = x.next?.owner === 'land-graph' && x.next.action.startsWith('finisher ') ? x.next.action.slice('finisher '.length).split(' ')[0]! : null;
    // LAND-REFUSAL-SELF-HEAL ④: a pregate RED goes to the fleet repair capsule with the red line itself, not only the step name.
    const r = x.cls === 'pregate-red' ? red?.get(x.pr) : undefined;
    const lines = r && rc.redLine ? r.steps.flatMap(s => { if (canStart && !canStart()) return []; try { const l = rc.redLine!(r.dir, s); return l ? [`${s}: ${l}`] : []; } catch { return []; } }) : [];
    // CONFLICT-REWORK-CLS-GAPS: tsc-preflight and content-vanished are the same shape — a repair-lane skip the author owns,
    // with no finisher job. Without this flag the plan says «no finisher kind» and hides which skip it was.
    const rework = x.action === 'skip' && (x.cls === 'merge-conflict' || x.cls === 'tsc-preflight' || x.cls === 'content-vanished') && x.next?.owner === 'author';
    // ELAN-REPAIR-GOAL-CONTRACT-MISSING: a review refusal carries the findings that block it (the repairer fixes those, not a guess)
    let must: readonly string[] | null = null;
    if (policy.reviewClasses?.includes(x.cls)) {
      if (canStart && !canStart()) break;
      try { must = rc.mustFix ? rc.mustFix(x.pr, pr.head) : null; } catch { must = null; }
      // no findings read = no cell this tick (a cell without them would block the next ones: its id is then «on the board»)
      if (!must?.length) { held.push({ pr: x.pr, action: 'skip', why: `${x.cls}: the review findings of ${pr.head.slice(0, 12)} are not readable yet — retried next tick` }); continue; }
    }
    refused.push({ pr, cls: x.cls, why: lines.length ? `${x.why} · red line ${lines.join(' · ')} · receipt ${r!.dir}` : x.why, finisher: fin, ...(x.next?.action === REBUILD_ACTION ? { rebuild: true } : {}), ...(rework ? { rework } : {}), ...(must?.length ? { mustFix: must } : {}) });
  }
  const outcomes: RepairCellTick['outcomes'] = [...held];
  let sourceRows: ReturnType<typeof import('../release-loop/checklist.js').listChecklist>['items'] | undefined;
  const cellOf = (pr: PrInfo) => {
    const ids = prCellIds(pr);
    if (ids.size !== 1) return undefined;
    const [id] = ids;
    if (!id || !board.ids.has(id)) return undefined;
    const { listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
    if (canStart && !canStart()) return undefined;
    sourceRows ??= listChecklist(board.version).items;
    return sourceRows.find(item => item.id === id);
  };
  const originalOf = (pr: PrInfo): GoalContract | undefined => {
    const contract = cellOf(pr)?.contract;
    return contract && !missingContractBlocks(contract).length ? contract : undefined;
  };
  const withRows = (r: RefusedPr): RefusedPr => {
    const goalRows = completionRowsOfCell(cellOf(r.pr));
    return goalRows.length ? { ...r, goalRows } : r;
  };
  if (canStart && !canStart()) return { version: board.version, outcomes };
  let due: readonly RefusedPr[] = refused;
  if (rc.wait) try {
    const open = refused.filter(r => !board.ids.has(`${policy.cell.idPrefix}${r.pr.number}`)), sorted = sortWaits(open, rc.wait.read(), rc.wait.policy(), rc.wait.now());
    if (live) rc.wait.write(sorted.after); // a wait that is not written down would start anew each time and never end
    const waits = new Set(sorted.waiting.map(w => w.pr));
    due = refused.filter(r => !waits.has(r.pr.number));
    outcomes.push(...sorted.waiting.map(w => ({ pr: w.pr, action: 'waits' as const, why: w.why })));
  } catch (error) { logDiagnostic('land-graph.repair-cell', 'waits-unreadable', { error: String(error).slice(0, 200) }, { level: 'warn' }); }
  let plans: RepairCellPlan[];
  try { plans = planRepairCells(due.map(withRows), jobs, board.ids, policy, originalOf, board.items); }
  catch (e) { return { version: board.version, outcomes, error: `repair planning failed: ${String(e).slice(0, 200)}` }; }
  for (const p of plans) {
    if (canStart && !canStart()) break;
    if (p.kind === 'skip') { outcomes.push({ pr: p.pr, action: 'skip', why: p.why }); continue; }
    if (p.kind === 'promote') {
      try {
        if (live) {
          if (!rc.promote) throw new Error('repair board cannot promote cells');
          rc.promote(board.version, p.expected, p.body);
        }
        outcomes.push({ pr: p.pr, id: p.id, action: live ? 'promoted' : 'would-promote', why: REBUILD_ACTION });
      } catch (e) {
        outcomes.push({ pr: p.pr, id: p.id, action: 'promotion-failed', why: String(e).slice(0, 200) });
      }
      continue;
    }
    if (!live) { outcomes.push({ pr: p.pr, id: p.id, action: 'would-add', why: p.deadEnd }); continue; }
    try { rc.add(board.version, p.input); outcomes.push({ pr: p.pr, id: p.id, action: 'added', why: p.deadEnd }); }
    catch (e) {
      // CONFLICT-REWORK-SKIP-VERDICT: the id lives on another board (an older release's cell for this PR) — reuse the id on the
      // current board instead of failing every tick (12-10 01:48: «#43271 다른 판에 이미 있는 칸» ate a slot each tick).
      if (!OTHER_BOARD.test(String(e))) { outcomes.push({ pr: p.pr, id: p.id, action: 'add-failed', why: String(e).slice(0, 200) }); continue; }
      if (canStart && !canStart()) break;
      try { rc.add(board.version, p.input, { reuse: true }); outcomes.push({ pr: p.pr, id: p.id, action: 'reused', why: `id on another board — re-registered on ${board.version} · ${p.deadEnd}`.slice(0, 300) }); }
      catch (e2) { outcomes.push({ pr: p.pr, id: p.id, action: 'add-failed', why: String(e2).slice(0, 200) }); }
    }
  }
  return { version: board.version, outcomes };
}

/** ELAN-REPAIR-GOAL-CONTRACT-MISSING (pure): the must-fix findings of the LATEST completed review of `pr` at `head` in the review
 *  ledger text (`<configRoot>/stage-ledger/review.jsonl` · phase result · meta.reviewed) · null = no such review / no findings. */
export function latestMustFix(ledgerText: string, pr: number, head: string): string[] | null {
  let found: string[] | null = null;
  for (const line of ledgerText.split('\n')) {
    if (!line.includes(head)) continue;
    let row: { phase?: unknown; meta?: { pr?: unknown; head?: unknown; reviewed?: unknown; failed?: unknown; must?: unknown } };
    try { row = JSON.parse(line) as typeof row; } catch { continue; }
    const m = row.meta;
    if (row.phase !== 'result' || !m || m.pr !== pr || m.head !== head || m.reviewed !== true || m.failed === true) continue;
    // verbatim (terra r2): no trim, no rewrap — only empty findings are dropped
    found = Array.isArray(m.must) ? m.must.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
  }
  return found?.length ? found : null;
}
