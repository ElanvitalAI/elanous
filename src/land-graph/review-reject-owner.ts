// REVIEW-REJECT-AUTO-REPAIR-OWNER (0.4.17 P1 · Claude OP 12-15 02:3x landing audit).
//
// S: the review-waiver judge turns an r1 FAIL whose residual findings block (triage core) into a `review-waiver-repair` row naming the
//    core findings · its next actor is the PR author's login. On fleet / capsule / OP branches nobody is behind that login any more:
//    12-15 02:2x five returned PRs (45814 · 45857 · 45910 · 45959 · 45934) had no repair owner on their land card, and the day's core
//    repairs were Claude OP hands by hand (18 inactive-hand PRs · 3 capsule PRs · 132 PRs with no active author).
// C: who repairs is a decision on facts the graph already reads — the triage's core findings · the PR branch / title · the lease ledger ·
//    the board — so it is two nodes of the waiver graph, not a new supervisor. The work goes through the existing fleet batch door
//    (`eln fleet batch` · goals {goal, pr, cell, files}) and the record is the PR card the receipt ledger already projects.
// Q: who repairs a core-returned PR whose author is gone, and where can anyone see it?
// A: `owner-plan` (judge) decides each core repair of this run (decideOwner): assign · alive (a live lease on its cell or
//    LAND-REPAIR-<pr> · a branch of no author-less class · inside the class's grace after the FAIL) · assigned (the card already names
//    an owner for this head) · landed (every cell the PR names is green → closed with a reason) · exhausted (max_rounds heads done).
//    `owner-act` (agent) writes the core-only r2 goal file, launches the fleet batch door when the gate cell is green (else the
//    assignment is `requested`), and writes one `repair` row into the receipt ledger → the PR card shows {s, owner, batch}.
//    Policy = graphs/policies/review-reject-repair-owner.yaml (no number, name or pattern of its own here).
// 세 얼굴: 관측 = ReviewWaiverResult.owners (each PR's decision ⊕ why) ⊕ the card's repair stage ⊕ <state>/<launch.dir>/<batch>/ /
//          판단 근거 = the YAML ⊕ triage findings ⊕ lease ledger ⊕ board status / 수복과 인계 = the capsule pushes the repair to the PR
//          branch (the train reviews the new head) · close comment on the PR · exhausted → one notice line to OP.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import type { InProcessHandler, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import type { PrInfo } from './land-graph.js';
import { repairCellContract } from './repair-cell.js';

export const REVIEW_REJECT_OWNER_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/review-reject-repair-owner.yaml');

export interface OwnerClass { readonly name: string; readonly branch: RegExp | null; readonly title: RegExp | null; readonly graceMin: number;
  /** REVIEW-REJECT-OWNER-IDEMPOTENT C2: a head commit younger than this (minutes) = the author is at work · absent = no activity rule */
  readonly alivePushMin?: number }
export interface RepairOwnerPolicy {
  readonly perTickMax: number;
  readonly classes: readonly OwnerClass[];
  readonly maxRounds: number;
  readonly launch: { readonly argv: readonly string[]; readonly gateCell: string | null; readonly owner: string; readonly cellPrefix: string; readonly dir: string };
  readonly goal: string;
  readonly claim: string;
  readonly close: { readonly enabled: boolean; readonly comment: string };
  readonly exhaustedNotice: { readonly to: string; readonly text: string } | null;
}

const bad = (m: string): never => { throw new Error(`review-reject-repair-owner policy: ${m}`); };
const posInt = (v: unknown, k: string): number => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : bad(`${k} must be a positive integer`));
const text = (v: unknown, k: string): string => (typeof v === 'string' && v.trim() ? v : bad(`${k} must be a non-empty string`));
const regex = (v: unknown, k: string): RegExp | null => {
  if (v === undefined || v === null) return null;
  try { return new RegExp(text(v, k)); } catch (e) { return bad(`${k} is not a regex (${e instanceof Error ? e.message : String(e)})`); }
};

/** Parse + validate (pure) · a broken policy is loud, never defaulted. */
export function parseRepairOwnerPolicy(raw: string): RepairOwnerPolicy {
  const y = parse(raw) as Record<string, unknown> | null;
  if (!y || typeof y !== 'object') return bad('empty or not a mapping');
  if (!Array.isArray(y.classes) || !y.classes.length) bad('classes must be a non-empty list');
  const classes = (y.classes as unknown[]).map((c, i): OwnerClass => {
    const o = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const branch = regex(o.branch, `classes[${i}].branch`); const title = regex(o.title, `classes[${i}].title`);
    if (!branch && !title) bad(`classes[${i}] needs branch or title`);
    const grace = o.grace_min;
    if (typeof grace !== 'number' || !Number.isInteger(grace) || grace < 0) bad(`classes[${i}].grace_min must be a non-negative integer`);
    const push = o.alive_push_min;
    if (push !== undefined && (typeof push !== 'number' || !Number.isInteger(push) || push < 1)) bad(`classes[${i}].alive_push_min must be a positive integer`);
    return { name: text(o.name, `classes[${i}].name`), branch, title, graceMin: grace as number, ...(typeof push === 'number' ? { alivePushMin: push } : {}) };
  });
  const l = (y.launch && typeof y.launch === 'object' ? y.launch : bad('launch must be a mapping')) as Record<string, unknown>;
  if (!Array.isArray(l.argv) || !l.argv.length || l.argv.some(a => typeof a !== 'string' || !a.trim())) bad('launch.argv must be a non-empty list of strings');
  const dir = text(l.dir, 'launch.dir');
  if (dir.startsWith('/') || dir.split('/').includes('..')) bad('launch.dir must stay under the land state root');
  const gate = l.gate_cell;
  if (gate !== undefined && gate !== null && gate !== '' && (typeof gate !== 'string' || !/^[A-Z][A-Z0-9-]+$/u.test(gate))) bad('launch.gate_cell must be a cell id or empty');
  const cellPrefix = text(l.cell_prefix, 'launch.cell_prefix');
  if (!/^[A-Z][A-Z0-9-]*-$/u.test(cellPrefix)) bad('launch.cell_prefix must be UPPER-KEBAB ending in «-»');
  const close = (y.close && typeof y.close === 'object' ? y.close : bad('close must be a mapping')) as Record<string, unknown>;
  if (typeof close.enabled !== 'boolean') bad('close.enabled must be true or false');
  const n = y.exhausted_notice as Record<string, unknown> | undefined;
  const goal = text(y.goal, 'goal');
  for (const slot of ['{pr}', '{branch}', '{head12}', '{findings}']) if (!goal.includes(slot)) bad(`goal must carry ${slot}`);
  return {
    perTickMax: posInt(y.per_tick_max, 'per_tick_max'), classes, maxRounds: posInt(y.max_rounds, 'max_rounds'),
    launch: { argv: (l.argv as string[]).map(a => a.trim()), gateCell: typeof gate === 'string' && gate ? gate : null, owner: text(l.owner, 'launch.owner'), cellPrefix, dir },
    goal, claim: text(y.claim, 'claim'),
    close: { enabled: close.enabled as boolean, comment: text(close.comment, 'close.comment') },
    exhaustedNotice: n ? { to: text(n.to, 'exhausted_notice.to'), text: text(n.text, 'exhausted_notice.text') } : null,
  };
}

export function loadRepairOwnerPolicy(path = process.env.ELANOUS_REVIEW_REJECT_OWNER_POLICY ?? REVIEW_REJECT_OWNER_POLICY_FILE): RepairOwnerPolicy {
  return parseRepairOwnerPolicy(readFileSync(path, 'utf8'));
}

// ── facts ⊕ decision (pure) ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** One core repair the waiver judge recorded (or still holds) this run — only the triage's blocking findings, never an edge one. */
export interface CoreRepair { readonly pr: number; readonly head: string; readonly failAt: string | null; readonly reasons: readonly string[]; readonly info: PrInfo }
export interface RepairStage { readonly s: string; readonly owner?: string; readonly batch?: string }
export interface OwnerFacts {
  readonly repair: CoreRepair;
  /** The cells the PR names (title · body · goal line). */
  readonly cells: readonly string[];
  /** Status of each named cell on its latest board (null = on no board read). */
  readonly cellStatus: Readonly<Record<string, string | null>>;
  /** A live writer of the PR's cells or of its repair cell (seat) · null = none. */
  readonly liveHolder: string | null;
  /** The PR card's repair stage for this head · null = none. */
  readonly card: RepairStage | null;
  /** Distinct heads of this PR the system already requested / launched a repair for. */
  readonly rounds: number;
  /** The launch gate cell is green (or there is no gate). */
  readonly gateOpen: boolean;
  /** REVIEW-REJECT-OWNER-IDEMPOTENT C1: this PR head's request already on disk (the oldest rro-<pr>-<head8>-* goals dir — duplicates of
   *  earlier ticks fold into it) · `launched` = any of them carries a batch.log (it was launched once) · null = none. */
  readonly request?: { readonly batch: string; readonly launched: boolean } | null;
  /** C2: when the PR's head commit was made (ISO) · null = unknown (no activity rule). */
  readonly pushedAt?: string | null;
}

export type OwnerKind = 'assign' | 'alive' | 'assigned' | 'landed' | 'exhausted' | 'skip';
export interface OwnerDecision { readonly kind: OwnerKind; readonly pr: number; readonly head: string; readonly why: string; readonly cls?: string; readonly cells?: readonly string[];
  /** The batch id a `requested` card already names — the launch reuses it (one batch per PR head). */
  readonly batch?: string }

/** The author class of a PR (first match by branch or title) · null = no author-less class (its author keeps the repair). */
export function ownerClassOf(pr: Pick<PrInfo, 'headRef' | 'title'>, p: RepairOwnerPolicy): OwnerClass | null {
  return p.classes.find(c => (!!c.branch && !!pr.headRef && c.branch.test(pr.headRef)) || (!!c.title && c.title.test(pr.title))) ?? null;
}

/** States of the card's repair stage that already name an owner for this head (a `requested` one only while the gate is shut). */
const HELD = new Set(['launching', 'launched', 'closed', 'exhausted']);

export function decideOwner(f: OwnerFacts, p: RepairOwnerPolicy, now: Date): OwnerDecision {
  const { pr, head } = f.repair;
  const d = (kind: OwnerKind, why: string, extra: Partial<OwnerDecision> = {}): OwnerDecision => ({ kind, pr, head, why, ...extra });
  if (!f.repair.reasons.length) return d('skip', 'no core finding (an edge-only verdict never launches a repair)');
  const cls = ownerClassOf(f.repair.info, p);
  if (!cls) return d('alive', `branch ${f.repair.info.headRef ?? '?'} is in no author-less class — its author keeps the repair`);
  if (f.liveHolder) return d('alive', `${f.liveHolder} holds a live lease on its cell — no second owner`, { cls: cls.name });
  const pushedMs = Date.parse(f.pushedAt ?? '');
  if (cls.alivePushMin && Number.isFinite(pushedMs) && now.getTime() - pushedMs < cls.alivePushMin * 60_000) {
    return d('alive', `head committed ${Math.max(0, Math.round((now.getTime() - pushedMs) / 60_000))}m ago (< ${cls.alivePushMin}m) — its author is at work`, { cls: cls.name });
  }
  const failMs = Date.parse(f.repair.failAt ?? '');
  if (cls.graceMin > 0 && (!Number.isFinite(failMs) || now.getTime() - failMs < cls.graceMin * 60_000)) {
    return d('alive', Number.isFinite(failMs) ? `${cls.name} grace ${cls.graceMin}m after the FAIL — the author may still answer` : 'FAIL time unknown — the author keeps it', { cls: cls.name });
  }
  // C1 · E1: a request of this head already on disk is the one request — launched once = held · waiting while the gate is shut
  if (f.request?.launched) return d('assigned', `request ${f.request.batch} was launched`, { cls: cls.name });
  if (f.request && !f.gateOpen && (!f.card || f.card.s === 'requested')) return d('assigned', `request ${f.request.batch} waits on the gate`, { cls: cls.name });
  if (f.card && (HELD.has(f.card.s) || (f.card.s === 'requested' && !f.gateOpen))) {
    return d('assigned', `card repair ${f.card.s}${f.card.owner ? ` · ${f.card.owner}` : ''}${f.card.batch ? ` · ${f.card.batch}` : ''}`, { cls: cls.name });
  }
  const cells = f.cells.filter(c => !c.startsWith(p.launch.cellPrefix));
  if (p.close.enabled && cells.length && cells.every(c => f.cellStatus[c] === 'green')) {
    return d('landed', `every named cell is green (${cells.join(' · ')}) — landed through another PR`, { cls: cls.name, cells });
  }
  // a `requested` card / an unlaunched request of this head is the same round (the gate opened) — not a new one
  const requested = f.card?.s === 'requested' || !!f.request;
  if (!requested && f.rounds >= p.maxRounds) return d('exhausted', `${f.rounds} system repair rounds already (max ${p.maxRounds})`, { cls: cls.name });
  const batch = f.request?.batch ?? (f.card?.s === 'requested' ? f.card.batch : undefined);
  return d('assign', `${cls.name} branch · no live author · core findings ${Math.max(0, f.repair.reasons.length - 1)}${requested ? ' · gate open: launching the requested batch' : ''}`,
    { cls: cls.name, ...(batch ? { batch } : {}) });
}

const fill = (t: string, vars: Readonly<Record<string, string>>): string => Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), t);

const CODE = /\.(?:[cm]?[jt]sx?)$/u;
const TEST = /\.(?:test|spec|sim\.test)\.[cm]?[jt]sx?$/u;
/** The PR's test files, or — when it has none — the sibling test of its first code file (the launch lint asks for one). */
export function focusedTests(files: readonly string[]): string[] {
  const tests = files.filter(f => TEST.test(f));
  if (tests.length) return tests;
  const code = files.find(f => CODE.test(f) && !f.endsWith('.d.ts'));
  return code ? [code.replace(/\.([cm]?[jt]sx?)$/u, '.test.$1')] : [];
}

/** C1 — this PR head's request on disk: the oldest `rro-<pr>-<head8>-<stamp>` dir under the launch dir (later duplicates fold into it)
 *  · launched = any of them holds a batch.log. Never deletes a duplicate (they are read, not cleaned). */
export function existingRequest(stateRoot: string, p: RepairOwnerPolicy, pr: number, head: string): { batch: string; launched: boolean } | null {
  const root = join(stateRoot, p.launch.dir);
  let names: string[];
  try { names = readdirSync(root); } catch { return null; }
  const prefix = `rro-${pr}-${head.slice(0, 8)}-`;
  const mine = names.filter(n => n.startsWith(prefix) && /^\d{14}$/u.test(n.slice(prefix.length))).sort();
  if (!mine.length) return null;
  return { batch: mine[0]!, launched: mine.some(n => existsSync(join(root, n, 'batch.log'))) };
}

export interface RepairGoalRow { readonly id: string; readonly goal: string; readonly pr: number; readonly cell: string; readonly files: readonly string[]; readonly contract: GoalContract; readonly indivisible: true }

/** The core-only r2 goal of one PR in the fleet batch door's goals-file shape ({goal, pr, cell, files} ⊕ its goal-contract@1). */
export function repairGoalRow(r: CoreRepair, p: RepairOwnerPolicy): RepairGoalRow {
  const cell = `${p.launch.cellPrefix}${r.pr}`;
  const tests = focusedTests(r.info.files);
  const files = [...new Set([...r.info.files, ...tests])];
  const findings = r.reasons.slice(1).map(x => `- ${x}`).join('\n') || `- ${r.reasons[0] ?? ''}`;
  const goal = fill(p.goal, { pr: String(r.pr), branch: r.info.headRef ?? '?', head12: r.head.slice(0, 12), title: r.info.title.replace(/\s+/gu, ' ').slice(0, 120),
    findings, test: tests[0] ?? 'the PR\'s test file' });
  return { id: cell, goal, pr: r.pr, cell, files, contract: repairCellContract(cell, r.pr, 'review-core', fill(p.claim, { pr: String(r.pr) })), indivisible: true };
}

// ── ports ⊕ handlers ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RepairCardRow { readonly pr: number; readonly head: string; readonly cell: string; readonly status: string; readonly owner: string; readonly batch: string; readonly ref: string }
export interface RepairOwnerPorts {
  policy?(): RepairOwnerPolicy;
  /** The cells this PR names (kit/cell-busy prCellIds). */
  cellsOf(pr: PrInfo): readonly string[];
  /** A cell's status on its latest board · null = on no board read. */
  cellStatus(id: string): string | null;
  /** The live writer of any of these cells (an active lease whose holder is not a confirmed-gone fleet batch) · null = none. */
  liveHolder(cells: readonly string[]): string | null;
  /** The PR card's repair stage when it is for `head` ⊕ distinct heads with a requested / launched repair row. */
  repairCard(pr: number, head: string): { stage: RepairStage | null; rounds: number };
  /** One `repair` row on the PR card (the receipt ledger's write door) → its id · or why it was not written. */
  recordCard(row: RepairCardRow): { id: string } | { error: string };
  /** The fleet batch door, detached (`eln <argv> --goals-file <goalsFile>` · output to `logFile`) → its pid · or why not. */
  launch(argv: readonly string[], goalsFile: string, logFile: string): { ok: true; pid: number } | { ok: false; detail: string };
  /** Close the PR with this comment → closed? */
  close(pr: number, comment: string): Promise<boolean>;
  /** One line to a seat. */
  notice?(to: string, text: string, correlationId: string): void;
  /** C2: when the PR's head commit was made (ISO) · null / absent = unknown. */
  pushedAt?(pr: PrInfo): string | null;
}

export interface OwnerOutcome { readonly pr: number; readonly head: string; readonly kind: OwnerKind; readonly why: string; readonly status?: string; readonly batch?: string; readonly card?: string; readonly goals?: string }

/** The owner nodes of graphs/land/review-waiver.yaml. `repairs` = this run's core repairs (the judge fills it) · `owners` = outcomes. */
export function repairOwnerHandlers(input: {
  readonly ports: RepairOwnerPorts | undefined; readonly stateRoot: string; readonly now: () => Date;
  readonly repairs: () => readonly CoreRepair[]; readonly owners: OwnerOutcome[]; readonly event?: (row: Record<string, unknown>) => void;
}): Record<string, InProcessHandler> {
  const ok = (result: Record<string, unknown>, outcome = 'ok'): InProcessHandlerResult => ({ ok: true, outcome, result });
  let plan: { decisions: OwnerDecision[]; gateOpen: boolean; policy: RepairOwnerPolicy } | null = null;
  return {
    'review-reject-owner-plan': async () => {
      plan = null;
      const ports = input.ports;
      if (!ports) return ok({ act: 0, why: 'no repair-owner ports' });
      let policy: RepairOwnerPolicy;
      try { policy = ports.policy ? ports.policy() : loadRepairOwnerPolicy(); } catch (e) { return ok({ act: 0, why: `policy unreadable: ${String(e).slice(0, 200)}` }); }
      const now = input.now();
      const gateOpen = !policy.launch.gateCell || (() => { try { return ports.cellStatus(policy.launch.gateCell!) === 'green'; } catch { return false; } })();
      const seen = new Set<number>();
      const decisions: OwnerDecision[] = [];
      let acting = 0;
      for (const r of input.repairs()) {
        if (seen.has(r.pr)) continue;
        seen.add(r.pr);
        let dec: OwnerDecision;
        try {
          const cells = [...ports.cellsOf(r.info)];
          const cellStatus = Object.fromEntries(cells.map(c => [c, ports.cellStatus(c)]));
          const card = ports.repairCard(r.pr, r.head);
          const request = existingRequest(input.stateRoot, policy, r.pr, r.head);
          const pushedAt = (() => { try { return ports.pushedAt?.(r.info) ?? null; } catch { return null; } })();
          dec = decideOwner({ repair: r, cells, cellStatus, liveHolder: ports.liveHolder([...cells, `${policy.launch.cellPrefix}${r.pr}`]), card: card.stage, rounds: card.rounds, gateOpen, request, pushedAt }, policy, now);
        } catch (e) { dec = { kind: 'skip', pr: r.pr, head: r.head, why: `facts unreadable: ${String(e).slice(0, 200)}` }; }
        // the per-run cap counts only decisions that act (a held / alive PR costs nothing)
        if (['assign', 'landed', 'exhausted'].includes(dec.kind)) {
          if (acting >= policy.perTickMax) { dec = { ...dec, kind: 'skip', why: `per_tick_max ${policy.perTickMax} reached — next run` }; } else acting++;
        }
        decisions.push(dec);
      }
      plan = { decisions, gateOpen, policy };
      for (const x of decisions.filter(x => !['assign', 'landed', 'exhausted'].includes(x.kind))) input.owners.push({ pr: x.pr, head: x.head, kind: x.kind, why: x.why });
      try { input.event?.({ event: 'review-reject-owner.plan', gateOpen, decisions: decisions.map(x => ({ pr: x.pr, kind: x.kind, why: x.why })) }); } catch { /* observation only */ }
      return ok({ act: acting, gate: gateOpen ? 'open' : 'shut', decided: decisions.length });
    },
    'review-reject-owner-act': async () => {
      const ports = input.ports;
      if (!ports || !plan) return ok({ acted: 0 });
      const { policy, gateOpen } = plan;
      const byPr = new Map(input.repairs().map(r => [r.pr, r]));
      const stamp = input.now().toISOString().replace(/[-:.TZ]/gu, '').slice(0, 14);
      let acted = 0;
      for (const dec of plan.decisions) {
        const r = byPr.get(dec.pr);
        if (!r || !['assign', 'landed', 'exhausted'].includes(dec.kind)) continue;
        const cell = `${policy.launch.cellPrefix}${dec.pr}`;
        const record = (status: string, owner: string, batch: string, ref: string): string | undefined => {
          const w = ports.recordCard({ pr: dec.pr, head: dec.head, cell, status, owner, batch, ref });
          return 'id' in w ? w.id : undefined;
        };
        if (dec.kind === 'landed') {
          const comment = fill(policy.close.comment, { cells: (dec.cells ?? []).join(' · '), head12: dec.head.slice(0, 12), pr: String(dec.pr) });
          const closed = await ports.close(dec.pr, comment).catch(() => false);
          const id = closed ? record('closed', 'review-reject-owner', '-', 'gh:pr-close') : undefined;
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'landed', why: dec.why, status: closed ? 'closed' : 'close-failed', ...(id ? { card: id } : {}) });
          if (closed) acted++;
          continue;
        }
        if (dec.kind === 'exhausted') {
          const id = record('exhausted', 'OP', '-', 'max-rounds');
          if (id && policy.exhaustedNotice && ports.notice) {
            try { ports.notice(policy.exhaustedNotice.to, fill(policy.exhaustedNotice.text, { pr: String(dec.pr), head12: dec.head.slice(0, 12), rounds: String(policy.maxRounds) }), `review-reject-owner:${dec.pr}:${dec.head.slice(0, 12)}`); } catch { /* the card row stands */ }
          }
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'exhausted', why: dec.why, status: 'exhausted', ...(id ? { card: id } : {}) });
          continue;
        }
        // assign: the goals file (the fleet batch door's input) first — the card names it whether or not the gate lets it run now
        const batch = dec.batch && /^rro-\d+-[0-9a-f]{8}-\d{14}$/u.test(dec.batch) ? dec.batch : `rro-${dec.pr}-${dec.head.slice(0, 8)}-${stamp}`;
        const dir = join(input.stateRoot, policy.launch.dir, batch);
        const goalsFile = join(dir, 'goals.json');
        try {
          mkdirSync(dir, { recursive: true });
          // C1: a reused request keeps its goal file (one goal file per head)
          if (!existsSync(goalsFile)) writeFileSync(goalsFile, `${JSON.stringify([repairGoalRow(r, policy)], null, 2)}\n`);
        } catch (e) {
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'assign', why: dec.why, status: 'goal-write-failed', batch });
          try { input.event?.({ event: 'review-reject-owner.goal-write-failed', pr: dec.pr, why: String(e).slice(0, 200) }); } catch { /* observation only */ }
          continue;
        }
        // #46593 r1 edge: the card row comes BEFORE the spawn — a card that cannot be written never launches (no owner the next run
        // could see = a second launch of the same head) · `launching` holds the head like `launched` (HELD), so a failed write after the
        // spawn still never launches twice · a failed spawn writes `launch-failed` (not held → the next run decides the PR again).
        const ref = relative(input.stateRoot, goalsFile);
        const why = gateOpen ? dec.why : `${dec.why} · launch waits on ${policy.launch.gateCell}`;
        const first = record(gateOpen ? 'launching' : 'requested', policy.launch.owner, batch, ref);
        if (!first) {
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'assign', why: `${why} · the PR card could not be written — nothing launched (the next run decides again)`, status: 'record-failed', batch, goals: goalsFile });
          try { input.event?.({ event: 'review-reject-owner.record-failed', pr: dec.pr, batch }); } catch { /* observation only */ }
          continue;
        }
        if (!gateOpen) {
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'assign', why, status: 'requested', batch, goals: goalsFile, card: first });
          acted++;
          continue;
        }
        const l = ports.launch(policy.launch.argv, goalsFile, join(dir, 'batch.log'));
        if (!l.ok) {
          const failed = record('launch-failed', policy.launch.owner, batch, ref);
          try { input.event?.({ event: 'review-reject-owner.launch-failed', pr: dec.pr, batch, detail: l.detail.slice(0, 300) }); } catch { /* observation only */ }
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'assign', why: `${why} · ${l.detail.slice(0, 200)}`, status: 'launch-failed', batch, goals: goalsFile,
            card: failed ?? first });
          continue;
        }
        const launched = record('launched', `${policy.launch.owner}#${l.pid}`, batch, ref);
        input.owners.push({ pr: dec.pr, head: dec.head, kind: 'assign', why: launched ? why : `${why} · launched pid ${l.pid} · the card keeps «launching» (write failed)`,
          status: 'launched', batch, goals: goalsFile, card: launched ?? first });
        acted++;
      }
      return ok({ acted });
    },
  };
}

/** One clause for the land tick line (assigned / requested / closed / exhausted PRs) · '' = nothing acted. */
export function repairOwnerLine(owners: readonly OwnerOutcome[] | undefined): string {
  const by = (s: string) => (owners ?? []).filter(o => o.status === s).map(o => `#${o.pr}`);
  const parts = [['launched', 'repair launched'], ['requested', 'repair requested'], ['closed', 'closed (cell landed)'], ['exhausted', 'repair rounds exhausted'],
    ['launch-failed', 'launch failed'], ['record-failed', 'card write failed (not launched)']].flatMap(([s, label]) => { const xs = by(s!); return xs.length ? [`${label} ${xs.join(',')}`] : []; });
  return parts.join(' · ');
}
