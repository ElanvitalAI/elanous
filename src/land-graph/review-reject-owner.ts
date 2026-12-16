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
// REPAIR-PLACEMENT-NEEDS-PR-READ (0.4.17 P0 · Claude OP 12-16 03:2x · 12 launches after the 12-15 23:44 gate opened, 0 effect: 6 refused
// on a spot host «the PR could not be read» · 4 «repair stranded … (terminal gate-failed)» on msb1 · 2 timeouts — and every one of them
// held its head for good): a launched request is no longer «held» on the batch.log's existence alone — the owner reads what its newest
// launch ended as (repair-attempt.ts). refused (nothing ran) → one `waiting` row with the reason, relaunched after
// relaunch.refused_after_min · stranded (a fix commit that never reached the PR branch) → one `stranded` row {host · branch · commit ·
// gate} and a retry whose goal names that commit, past stranded.retries → handed to stranded.handoff.to (one `handed` row ⊕ notice).
// A refused or stranded launch takes no repair round (E1). The placement half (a repair batch never goes to a host without GitHub
// access) is the batch door's: src/worker/fleet-batch-remote.ts batchRemoteRoom `prAccess`.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import type { InProcessHandler, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import type { GoalContract } from '../kit/goal-contract/index.js';
import type { PrInfo } from './land-graph.js';
import { repairCellContract } from './repair-cell.js';
import { ROUND_FREE, readRepairAttempt, type RepairAttempt } from './repair-attempt.js';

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
  /** REPAIR-PLACEMENT-NEEDS-PR-READ E1: a launch that ended refused (nothing ran) runs again this many minutes after it was launched ·
   *  `maxRefusals` refused launches of one head → handed on (no endless relaunch). */
  readonly relaunch: { readonly refusedAfterMin: number; readonly maxRefusals: number };
  /** C2: a launch that ended stranded is retried this many times (its goal carries `retryNote`), then handed on. */
  readonly stranded: { readonly retries: number; readonly retryNote: string };
  /** Who gets a head the system stops relaunching (stranded past its retries · refused `maxRefusals` times) ⊕ the notice texts. */
  readonly handoff: { readonly to: string; readonly stranded: string; readonly refused: string };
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
  const rl = (y.relaunch && typeof y.relaunch === 'object' ? y.relaunch : bad('relaunch must be a mapping')) as Record<string, unknown>;
  const st = (y.stranded && typeof y.stranded === 'object' ? y.stranded : bad('stranded must be a mapping')) as Record<string, unknown>;
  const retries = st.retries;
  if (typeof retries !== 'number' || !Number.isInteger(retries) || retries < 0) bad('stranded.retries must be a non-negative integer');
  const ho = (y.handoff && typeof y.handoff === 'object' ? y.handoff : bad('handoff must be a mapping')) as Record<string, unknown>;
  const retryNote = text(st.retry_note, 'stranded.retry_note');
  for (const slot of ['{branch}', '{commit}', '{gate}']) if (!retryNote.includes(slot)) bad(`stranded.retry_note must carry ${slot}`);
  const goal = text(y.goal, 'goal');
  for (const slot of ['{pr}', '{branch}', '{head12}', '{findings}']) if (!goal.includes(slot)) bad(`goal must carry ${slot}`);
  return {
    perTickMax: posInt(y.per_tick_max, 'per_tick_max'), classes, maxRounds: posInt(y.max_rounds, 'max_rounds'),
    launch: { argv: (l.argv as string[]).map(a => a.trim()), gateCell: typeof gate === 'string' && gate ? gate : null, owner: text(l.owner, 'launch.owner'), cellPrefix, dir },
    goal, claim: text(y.claim, 'claim'),
    close: { enabled: close.enabled as boolean, comment: text(close.comment, 'close.comment') },
    exhaustedNotice: n ? { to: text(n.to, 'exhausted_notice.to'), text: text(n.text, 'exhausted_notice.text') } : null,
    relaunch: { refusedAfterMin: posInt(rl.refused_after_min, 'relaunch.refused_after_min'), maxRefusals: posInt(rl.max_refusals, 'relaunch.max_refusals') },
    stranded: { retries: retries as number, retryNote },
    handoff: { to: text(ho.to, 'handoff.to'), stranded: text(ho.stranded, 'handoff.stranded'), refused: text(ho.refused, 'handoff.refused') },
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
  readonly request?: HeadRequest | null;
  /** REPAIR-PLACEMENT-NEEDS-PR-READ E1: earlier heads of this PR whose every launch ended refused or stranded — they took no round. */
  readonly freeRounds?: number;
  /** C2: head push time (ISO, falling back to commit time) · null = unknown (no activity rule). */
  readonly pushedAt?: string | null;
}

/** C1 — this PR head's request on disk (see existingRequest). */
export interface HeadRequest {
  readonly batch: string;
  readonly launched: boolean;
  /** REPAIR-PLACEMENT-NEEDS-PR-READ: what the newest launch of this head ended as · null / absent = none read. */
  readonly last?: RepairAttempt | null;
  /** C2: launches of this head that ended stranded. */
  readonly strandedTries?: number;
  /** E1: launches of this head that ended refused. */
  readonly refusedTries?: number;
  /** C2: the newest launch of this head that ended stranded (a relaunch after a refused retry still names its commit) · null = none. */
  readonly lastStranded?: RepairAttempt | null;
  /** C2: this head's stranded repair was already handed on (the handoff mark in a request dir). */
  readonly handed?: boolean;
}

export type OwnerKind = 'assign' | 'alive' | 'assigned' | 'landed' | 'exhausted' | 'skip' | 'waiting' | 'handoff';
export interface OwnerDecision { readonly kind: OwnerKind; readonly pr: number; readonly head: string; readonly why: string; readonly cls?: string; readonly cells?: readonly string[];
  /** The batch id a `requested` card already names — the launch reuses it (one batch per PR head). */
  readonly batch?: string;
  /** REPAIR-PLACEMENT-NEEDS-PR-READ: the refused / stranded launch this decision answers (a relaunch · a retry · a wait · a handoff). */
  readonly attempt?: RepairAttempt;
  /** C2: the stranded launch a relaunch still retries (its goal keeps the commit and the host). */
  readonly stranded?: RepairAttempt }

/** The decisions the act node carries out — every one but `waiting` counts toward per_tick_max. */
const ACTING: ReadonlySet<OwnerKind> = new Set(['assign', 'landed', 'exhausted', 'handoff']);
/** C2: the mark a handed-on head leaves in its newest request dir (the handoff happens once even when the card cannot be written). */
export const HANDOFF_MARK = 'handoff';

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
    return d('alive', `head activity ${Math.max(0, Math.round((now.getTime() - pushedMs) / 60_000))}m ago (< ${cls.alivePushMin}m) — its author is at work`, { cls: cls.name });
  }
  const failMs = Date.parse(f.repair.failAt ?? '');
  if (cls.graceMin > 0 && (!Number.isFinite(failMs) || now.getTime() - failMs < cls.graceMin * 60_000)) {
    return d('alive', Number.isFinite(failMs) ? `${cls.name} grace ${cls.graceMin}m after the FAIL — the author may still answer` : 'FAIL time unknown — the author keeps it', { cls: cls.name });
  }
  // C1 · E1: a request of this head already on disk is the one request — launched once = held · waiting while the gate is shut
  // REPAIR-PLACEMENT-NEEDS-PR-READ: … unless its newest launch ended refused (nothing ran) or stranded (its fix commit never reached the
  // PR branch) — that launch is answered below (after the landed check) and the card's held stage no longer stops it
  const last = f.request?.launched ? f.request.last ?? null : null;
  const again = last && ROUND_FREE.has(last.kind) ? last : null;
  // C2 · E1: handed once — by the dir mark, or by the card when the mark could not be written
  if (again && (f.request?.handed || f.card?.s === 'handed')) return d('assigned', `${again.kind} repair of this head already handed to ${p.handoff.to}`, { cls: cls.name });
  if (!again) {
    if (f.request?.launched) return d('assigned', `request ${f.request.batch} was launched${last && last.kind !== 'running' ? ` · ${last.batch} ended ${last.kind}` : ''}`, { cls: cls.name });
    if (f.request && !f.gateOpen && (!f.card || f.card.s === 'requested')) return d('assigned', `request ${f.request.batch} waits on the gate`, { cls: cls.name });
    if (f.card && (HELD.has(f.card.s) || (f.card.s === 'requested' && !f.gateOpen))) {
      return d('assigned', `card repair ${f.card.s}${f.card.owner ? ` · ${f.card.owner}` : ''}${f.card.batch ? ` · ${f.card.batch}` : ''}`, { cls: cls.name });
    }
  }
  const cells = f.cells.filter(c => !c.startsWith(p.launch.cellPrefix));
  if (p.close.enabled && cells.length && cells.every(c => f.cellStatus[c] === 'green')) {
    return d('landed', `every named cell is green (${cells.join(' · ')}) — landed through another PR`, { cls: cls.name, cells });
  }
  if (again) return againDecision(again, f, p, now, cls.name, d);
  // a `requested` card / an unlaunched request of this head is the same round (the gate opened) — not a new one
  const requested = f.card?.s === 'requested' || !!f.request;
  // E1: an earlier head whose every launch was refused or stranded took no round
  const rounds = Math.max(0, f.rounds - (f.freeRounds ?? 0));
  if (!requested && rounds >= p.maxRounds) return d('exhausted', `${rounds} system repair rounds already (max ${p.maxRounds})`, { cls: cls.name });
  const batch = f.request?.batch ?? (f.card?.s === 'requested' ? f.card.batch : undefined);
  return d('assign', `${cls.name} branch · no live author · core findings ${Math.max(0, f.repair.reasons.length - 1)}${requested ? ' · gate open: launching the requested batch' : ''}`,
    { cls: cls.name, ...(batch ? { batch } : {}) });
}

/** REPAIR-PLACEMENT-NEEDS-PR-READ — the answer to a launch of this head that ended refused or stranded (neither takes a round). */
function againDecision(a: RepairAttempt, f: OwnerFacts, p: RepairOwnerPolicy, now: Date, cls: string,
  d: (kind: OwnerKind, why: string, extra?: Partial<OwnerDecision>) => OwnerDecision): OwnerDecision {
  if (!f.gateOpen) return d('assigned', `${a.batch} ended ${a.kind} · the next launch waits on ${p.launch.gateCell}`, { cls });
  if (a.kind === 'refused') {
    // E1: nothing ran (no host with room that can read and push the PR · a refused spawn) — wait, then run again; never a round ·
    // relaunch.max_refusals refusals of this head → handed on once (a refusal that never clears is not relaunched forever)
    const refusals = f.request?.refusedTries ?? 1;
    if (refusals >= p.relaunch.maxRefusals) return d('handoff', `refused ${refusals}× (${a.detail.slice(0, 160)}) · handed to ${p.handoff.to}`, { cls, attempt: a });
    const ageMin = (now.getTime() - Date.parse(a.at ?? '')) / 60_000;
    if (Number.isFinite(ageMin) && ageMin < p.relaunch.refusedAfterMin) {
      const left = Math.ceil(p.relaunch.refusedAfterMin - ageMin);
      // one `waiting` row per head: the card already says so → nothing to write
      return f.card?.s === 'waiting' ? d('assigned', `waiting: ${a.batch} refused — relaunch in ${left}m`, { cls })
        : d('waiting', `${a.batch} refused (${a.detail.slice(0, 200)}) — relaunch in ${left}m · no round used`, { cls, attempt: a });
    }
    const st = f.request?.lastStranded ?? null;
    return d('assign', `relaunch: ${a.batch} refused (${a.detail.slice(0, 160)}) — a refused launch takes no round${st ? ` · still the retry of ${st.batch}` : ''}`,
      { cls, attempt: a, ...(st ? { stranded: st } : {}) });
  }
  // C2: a fix commit that never reached the PR branch — retried with the commit named, past stranded.retries handed on
  const s = a.stranded!;
  const tries = f.request?.strandedTries ?? 1;
  const where = `${s.branch} ${s.commit.slice(0, 12)} on ${s.host ?? '?'} (gate ${s.gate})`;
  if (tries > p.stranded.retries) return d('handoff', `stranded ${tries}× — ${where} · handed to ${p.handoff.to}`, { cls, attempt: a });
  return d('assign', `retry ${tries}/${p.stranded.retries}: ${a.batch} stranded ${where} — no round used`, { cls, attempt: a, stranded: a });
}

/** C2: the card's `ref` of a stranded launch — host · branch · commit · failing gate. */
export function strandedRef(a: RepairAttempt): string {
  const s = a.stranded;
  return s ? `${s.host ?? '?'}:${s.branch}@${s.commit.slice(0, 12)} · gate ${s.gate}` : a.detail.slice(0, 200);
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
 *  · a batch.log holds the head unless the matching spawn failed before any output. Never deletes a duplicate (they are read, not cleaned).
 *  REPAIR-PLACEMENT-NEEDS-PR-READ: ⊕ what the newest launch ended as · how many ended stranded · whether it was handed on. */
export function existingRequest(stateRoot: string, p: RepairOwnerPolicy, pr: number, head: string, card?: RepairStage | null): HeadRequest | null {
  const root = join(stateRoot, p.launch.dir);
  let names: string[];
  try { names = readdirSync(root); } catch { return null; }
  const prefix = `rro-${pr}-${head.slice(0, 8)}-`;
  const mine = names.filter(n => n.startsWith(prefix) && /^\d{14}$/u.test(n.slice(prefix.length))).sort();
  if (!mine.length) return null;
  const attempts = mine.flatMap(n => {
    // The live port opens the log before spawn. An empty log alone can also mean a quiet, running child.
    if (card?.s === 'launch-failed' && card.batch === n) {
      try { if (statSync(join(root, n, 'batch.log')).size === 0) return []; } catch { /* keep unreadable evidence */ }
    }
    const a = readRepairAttempt(root, n);
    return a ? [a] : [];
  });
  return { batch: mine[0]!, launched: attempts.length > 0, last: attempts.at(-1) ?? null, strandedTries: attempts.filter(a => a.kind === 'stranded').length,
    refusedTries: attempts.filter(a => a.kind === 'refused').length, lastStranded: attempts.filter(a => a.kind === 'stranded').at(-1) ?? null,
    handed: mine.some(n => existsSync(join(root, n, HANDOFF_MARK))) };
}

/** E1 — earlier heads of this PR (not `head`) whose every launch ended refused or stranded: they took no repair round. */
export function roundFreeHeads(stateRoot: string, p: RepairOwnerPolicy, pr: number, head: string): number {
  const root = join(stateRoot, p.launch.dir);
  let names: string[];
  try { names = readdirSync(root); } catch { return 0; }
  const byHead = new Map<string, RepairAttempt[]>();
  for (const n of names.sort()) {
    const m = new RegExp(`^rro-${pr}-([0-9a-f]{8})-\\d{14}$`, 'u').exec(n);
    if (!m || m[1] === head.slice(0, 8)) continue;
    const a = readRepairAttempt(root, n);
    if (a) byHead.set(m[1]!, [...(byHead.get(m[1]!) ?? []), a]);
  }
  return [...byHead.values()].filter(xs => xs.length > 0 && xs.every(a => ROUND_FREE.has(a.kind))).length;
}

export interface RepairGoalRow { readonly id: string; readonly goal: string; readonly pr: number; readonly cell: string; readonly files: readonly string[]; readonly contract: GoalContract; readonly indivisible: true;
  /** C2: a stranded retry runs on the host whose checkout holds the fix commit (the batch door's `preferHost`). */
  readonly preferHost?: string }

/** The core-only r2 goal of one PR in the fleet batch door's goals-file shape ({goal, pr, cell, files} ⊕ its goal-contract@1). */
export function repairGoalRow(r: CoreRepair, p: RepairOwnerPolicy, stranded?: RepairAttempt): RepairGoalRow {
  const cell = `${p.launch.cellPrefix}${r.pr}`;
  const tests = focusedTests(r.info.files);
  const files = [...new Set([...r.info.files, ...tests])];
  const findings = r.reasons.slice(1).map(x => `- ${x}`).join('\n') || `- ${r.reasons[0] ?? ''}`;
  const goal = fill(p.goal, { pr: String(r.pr), branch: r.info.headRef ?? '?', head12: r.head.slice(0, 12), title: r.info.title.replace(/\s+/gu, ' ').slice(0, 120),
    findings, test: tests[0] ?? 'the PR\'s test file' });
  // C2: a retry after a stranded launch names the fix commit it left (on its host's checkout) and the gate that failed
  const s = stranded?.stranded;
  const note = s ? `\n\n${fill(p.stranded.retryNote, { host: s.host ?? '?', branch: s.branch, commit: s.commit, gate: s.gate, pr: String(r.pr) })}` : '';
  const host = s?.host && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(s.host) ? s.host : null;
  return { id: cell, goal: `${goal}${note}`, pr: r.pr, cell, files, contract: repairCellContract(cell, r.pr, 'review-core', fill(p.claim, { pr: String(r.pr) })), indivisible: true,
    ...(host ? { preferHost: host } : {}) };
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
  /** C2: head push time (ISO, falling back to commit time) · null / absent = unknown. */
  pushedAt?(prs: readonly PrInfo[]): ReadonlyMap<number, string> | null;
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
      const repairs = input.repairs();
      const active = repairs.map(r => r.info).filter(pr => ownerClassOf(pr, policy)?.alivePushMin);
      let pushes: ReadonlyMap<number, string> | null = null;
      try { if (active.length) pushes = ports.pushedAt?.(active) ?? null; } catch { /* unknown activity: use FAIL grace */ }
      for (const r of repairs) {
        if (seen.has(r.pr)) continue;
        seen.add(r.pr);
        let dec: OwnerDecision;
        try {
          const cells = [...ports.cellsOf(r.info)];
          const cellStatus = Object.fromEntries(cells.map(c => [c, ports.cellStatus(c)]));
          const card = ports.repairCard(r.pr, r.head);
          const request = existingRequest(input.stateRoot, policy, r.pr, r.head, card.stage);
          const freeRounds = roundFreeHeads(input.stateRoot, policy, r.pr, r.head);
          const pushedAt = pushes?.get(r.pr) ?? null;
          dec = decideOwner({ repair: r, cells, cellStatus, liveHolder: ports.liveHolder([...cells, `${policy.launch.cellPrefix}${r.pr}`]), card: card.stage, rounds: card.rounds, gateOpen, request, freeRounds, pushedAt }, policy, now);
        } catch (e) { dec = { kind: 'skip', pr: r.pr, head: r.head, why: `facts unreadable: ${String(e).slice(0, 200)}` }; }
        // the per-run cap counts only decisions that act (a held / alive PR costs nothing · a `waiting` row is one card write)
        if (ACTING.has(dec.kind)) {
          if (acting >= policy.perTickMax) { dec = { ...dec, kind: 'skip', why: `per_tick_max ${policy.perTickMax} reached — next run` }; } else acting++;
        }
        decisions.push(dec);
      }
      plan = { decisions, gateOpen, policy };
      for (const x of decisions.filter(x => !ACTING.has(x.kind) && x.kind !== 'waiting')) input.owners.push({ pr: x.pr, head: x.head, kind: x.kind, why: x.why });
      try { input.event?.({ event: 'review-reject-owner.plan', gateOpen, decisions: decisions.map(x => ({ pr: x.pr, kind: x.kind, why: x.why })) }); } catch { /* observation only */ }
      const waiting = decisions.filter(x => x.kind === 'waiting').length;
      return ok({ act: acting + waiting, gate: gateOpen ? 'open' : 'shut', decided: decisions.length });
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
        if (!r || !(ACTING.has(dec.kind) || dec.kind === 'waiting')) continue;
        const cell = `${policy.launch.cellPrefix}${dec.pr}`;
        const record = (status: string, owner: string, batch: string, ref: string): string | undefined => {
          const w = ports.recordCard({ pr: dec.pr, head: dec.head, cell, status, owner, batch, ref });
          return 'id' in w ? w.id : undefined;
        };
        const a = dec.attempt;
        // REPAIR-PLACEMENT-NEEDS-PR-READ E1: a refused launch waits — one `waiting` row naming why (the next run after the wait relaunches)
        if (dec.kind === 'waiting' && a) {
          const id = record('waiting', policy.launch.owner, a.batch, `refused: ${a.detail.slice(0, 200)}`);
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'waiting', why: dec.why, status: 'waiting', batch: a.batch, ...(id ? { card: id } : {}) });
          continue;
        }
        // C2 · E1: stranded past its retries / refused relaunch.max_refusals times → the supervisor (the mark first: handed once, whether
        // or not the card / notice go out)
        if (dec.kind === 'handoff' && a) {
          try { writeFileSync(join(input.stateRoot, policy.launch.dir, a.batch, HANDOFF_MARK), `${input.now().toISOString()} ${a.kind} ${strandedRef(a)}\n`); } catch { /* the card row still names it */ }
          const ho = policy.handoff;
          const s = a.stranded;
          const id = record('handed', ho.to, a.batch, `${a.kind === 'refused' ? 'refused: ' : ''}${strandedRef(a)}`);
          if (ports.notice) {
            const vars = { pr: String(dec.pr), head12: dec.head.slice(0, 12), host: s?.host ?? a.host ?? '?', branch: s?.branch ?? '?', commit: s?.commit ?? '?', gate: s?.gate ?? '?',
              batch: a.batch, count: String(policy.relaunch.maxRefusals), detail: a.detail.slice(0, 200) };
            try { ports.notice(ho.to, fill(a.kind === 'refused' ? ho.refused : ho.stranded, vars), `review-reject-owner:${dec.pr}:${dec.head.slice(0, 12)}:${a.kind}`); } catch { /* the card row stands */ }
          }
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'handoff', why: dec.why, status: 'handed', batch: a.batch, ...(id ? { card: id } : {}) });
          acted++;
          continue;
        }
        // C2: a stranded launch is one owner row {host · branch · commit · gate} before its retry goes out
        if (dec.kind === 'assign' && a?.kind === 'stranded') record('stranded', policy.launch.owner, a.batch, strandedRef(a));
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
        // REPAIR-PLACEMENT-NEEDS-PR-READ: a relaunch / retry is a new request dir of the same head (each launch keeps its own batch.log)
        const batch = !a && dec.batch && /^rro-\d+-[0-9a-f]{8}-\d{14}$/u.test(dec.batch) ? dec.batch : `rro-${dec.pr}-${dec.head.slice(0, 8)}-${stamp}`;
        const dir = join(input.stateRoot, policy.launch.dir, batch);
        const goalsFile = join(dir, 'goals.json');
        try {
          mkdirSync(dir, { recursive: true });
          // C1: a reused request keeps its goal file (one goal file per head) · C2: a retry's goal names the stranded commit
          if (!existsSync(goalsFile)) writeFileSync(goalsFile, `${JSON.stringify([repairGoalRow(r, policy, dec.stranded)], null, 2)}\n`);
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
        // a relaunch / retry is one `relaunched` row before its spawn (the receipt door keeps one row per status and head — the head's
        // own hold is its request dirs on disk, not the card) · a first launch keeps launching → launched
        const first = record(a ? 'relaunched' : gateOpen ? 'launching' : 'requested', policy.launch.owner, batch, ref);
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
        if (a) {
          input.owners.push({ pr: dec.pr, head: dec.head, kind: 'assign', why: `${why} · pid ${l.pid}`, status: 'relaunched', batch, goals: goalsFile, card: first });
          acted++;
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
  const parts = [['launched', 'repair launched'], ['relaunched', 'repair relaunched'], ['requested', 'repair requested'], ['waiting', 'repair waiting (launch refused)'],
    ['handed', 'stranded repair handed on'], ['closed', 'closed (cell landed)'], ['exhausted', 'repair rounds exhausted'],
    ['launch-failed', 'launch failed'], ['record-failed', 'card write failed (not launched)']].flatMap(([s, label]) => { const xs = by(s!); return xs.length ? [`${label} ${xs.join(',')}`] : []; });
  return parts.join(' · ');
}
