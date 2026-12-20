// PR-STEWARD-ELAN create gate (CEO 12-19 16:5x · OP 조직 결정 PR-INVENTORY-RNR). One gate on every automated `gh pr create`
// that goes through the governed gh door (src/git-fs/gh-cli.ts runGhCliWithResult — fleet ship · capsule · self-impl ·
// OpenPullRequest · the gh shim):
//   ① no cell id → refused (reason row)
//   ② an open PR of the same cell on another branch → no new PR; the call names that PR (row: this branch is a proposal for it)
// S: 12-19 open PRs 818 → 406 by hand · 270 (33%) had no cell id · the fleet ship path never asked whether the cell already had an
//    open PR (the hand tab's `work next` does — wip-pr). Q: where does one check catch every automated path? A: the gh door.
// Values = graphs/policies/pr-steward.yaml `create_gate:` (this file holds none). Reads only the shared open-PR snapshot
// (kit/pr-aging readCachedOpenPrs · zero GitHub calls). A person's branch (no agent runtime · no run id) is exempt.
// 세 얼굴: 관측 = <stateRoot>/<create_gate.ledger> rows / 판단 근거 = prWorkFingerprint of the PR's own title·body·branch ⊕ the
// snapshot / 수복과 인계 = a refusal deletes nothing (the pushed branch stays) · a routed branch is a proposal row PR-STEWARD hands
// to the open PR's owner · `enabled: false` or env ELANOUS_PR_CREATE_GATE=off → pass · an unreadable policy refuses an agent's create.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { verifiedCanaryDraft, type CanaryPublication } from './fleet-canary.js';
import { extractPrCreatePayload, prWorkFingerprint, type FingerprintPrInput } from '../pr-aging/dup-supersede.js';

export interface CreateGatePolicy {
  readonly enabled: boolean;
  readonly requireCell: boolean;
  readonly acceptGoalFingerprint: boolean;
  readonly routeSameCell: boolean;
  readonly stackCells: readonly string[];
  readonly exemptTitlePatterns: readonly RegExp[];
  readonly ledger: string;
}

export const prStewardPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'pr-steward.yaml');

/** Parse `create_gate:` of graphs/policies/pr-steward.yaml. Missing / invalid → throws (the caller passes the call through). */
export function parseCreateGatePolicy(text: string): CreateGatePolicy {
  const g = (parse(text) as Record<string, Record<string, unknown>> | null)?.create_gate;
  if (!g || typeof g !== 'object') throw new Error('pr-steward policy: invalid create_gate');
  const bool = (k: string): boolean => {
    if (typeof g[k] !== 'boolean') throw new Error(`pr-steward policy: invalid create_gate.${k}`);
    return g[k] as boolean;
  };
  const cells = g.stack_cells;
  if (!Array.isArray(cells) || !cells.every(c => typeof c === 'string' && c)) throw new Error('pr-steward policy: invalid create_gate.stack_cells');
  const pats = g.exempt_title_patterns;
  if (!Array.isArray(pats) || !pats.every(x => typeof x === 'string' && x)) throw new Error('pr-steward policy: invalid create_gate.exempt_title_patterns');
  const exemptTitlePatterns = (pats as string[]).map(x => new RegExp(x, 'u'));
  const ledger = g.ledger;
  if (typeof ledger !== 'string' || !ledger || ledger.includes('..') || ledger.startsWith('/')) throw new Error('pr-steward policy: invalid create_gate.ledger');
  return { enabled: bool('enabled'), requireCell: bool('require_cell'), acceptGoalFingerprint: bool('accept_goal_fingerprint'),
    routeSameCell: bool('route_same_cell'), stackCells: cells as string[], exemptTitlePatterns, ledger };
}

/** The live policy · null = unreadable (the gate passes every call). */
export function liveCreateGatePolicy(path = prStewardPolicyPath()): CreateGatePolicy | null {
  try { return parseCreateGatePolicy(readFileSync(path, 'utf8')); } catch { return null; }
}

/** Who is creating: the land-attribution author fingerprint fields the gate reads. */
export interface GateAuthor { readonly runtime: string | null; readonly run: string | null; readonly seat?: string | null }

/** A person at a terminal = no agent runtime and no run id (resolveAuthorFingerprint found none) — exempt. */
export function isHumanAuthor(a: GateAuthor): boolean { return !a.runtime && !a.run; }

export type CreateGateDecision =
  | { readonly kind: 'pass'; readonly why: string; readonly cell?: string }
  | { readonly kind: 'refuse'; readonly why: string }
  | { readonly kind: 'route'; readonly why: string; readonly cell: string; readonly pr: number; readonly others: readonly number[] };

/**
 * Decide one `gh pr create` call. `openPrs` = the shared snapshot (empty = unknown: no routing, the cell rule still applies).
 * Non-create args → pass. The policy decides every rule; a disabled policy passes.
 */
export function planPrCreateGate(input: {
  args: readonly string[]; openPrs: readonly FingerprintPrInput[]; author: GateAuthor; policy: CreateGatePolicy | null; env?: NodeJS.ProcessEnv;
  /** the checkout's current branch — the head gh uses when the args carry no `--head` (review r1) */
  canary?: CanaryPublication;
  currentBranch?: string | null;
}): CreateGateDecision {
  const { args, policy } = input;
  if (args[0] !== 'pr' || args[1] !== 'create') return { kind: 'pass', why: 'not a pr create' };
  if ((input.env ?? process.env).ELANOUS_PR_CREATE_GATE === 'off') return { kind: 'pass', why: 'create gate off (env)' };
  if (input.canary && policy?.enabled) {
    return verifiedCanaryDraft(args, input.canary)
      ? { kind: 'pass', why: 'verified fleet canary draft' }
      : { kind: 'refuse', why: 'unverified fleet canary draft or unexpected paths' };
  }
  if (isHumanAuthor(input.author)) return { kind: 'pass', why: 'human branch exempt' };
  // review r2: an unreadable policy is not «off» — an agent's create is refused until the file reads again (fail closed)
  if (!policy) return { kind: 'refuse', why: 'graphs/policies/pr-steward.yaml unreadable — the create gate fails closed (set create_gate.enabled: false to turn it off)' };
  if (!policy.enabled) return { kind: 'pass', why: 'create gate off (policy)' };
  const parsed = extractPrCreatePayload(args);
  if (!parsed) return { kind: 'pass', why: 'interactive or help create' };
  const payload = parsed.headRef || !input.currentBranch ? parsed : { ...parsed, headRef: input.currentBranch };
  if (policy.exemptTitlePatterns.some(re => re.test(payload.title))) return { kind: 'pass', why: 'machine PR title exempt' };
  const fp = prWorkFingerprint(payload);
  const cell = fp && (fp.kind === 'cell' || policy.acceptGoalFingerprint) ? fp.id : null;
  if (!cell) {
    return policy.requireCell
      ? { kind: 'refuse', why: 'no cell id in title, body «칸:» line, or branch — a PR needs its cell (PR-STEWARD create gate)' }
      : { kind: 'pass', why: 'no cell id (require_cell off)' };
  }
  if (!policy.routeSameCell || policy.stackCells.includes(cell)) return { kind: 'pass', why: 'cell may stack', cell };
  const same: number[] = [];
  for (const p of input.openPrs) {
    const n = p.pr ?? p.number;
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) continue;
    if (payload.headRef && p.headRef && payload.headRef === p.headRef) continue; // the same branch: gh answers «already exists»
    const other = prWorkFingerprint(p);
    if (other && other.key === `${fp!.kind}:${cell}`) same.push(n);
  }
  if (!same.length) return { kind: 'pass', why: input.openPrs.length ? 'no open PR of this cell' : 'no open-PR snapshot (routing unknown)', cell };
  same.sort((a, b) => b - a);
  return { kind: 'route', why: `cell ${cell} already has open #${same[0]} — this branch is a proposal for it, not a new PR`, cell, pr: same[0]!, others: same.slice(1) };
}

/** Where a row goes when the policy itself is unreadable (the refusal must still leave its reason) — the policy's default value. */
const FALLBACK_LEDGER = 'pr-steward/create-gate.jsonl'; // not-policy: same as graphs/policies/pr-steward.yaml create_gate.ledger (used only when that file is unreadable)

export interface GateLedgerRow {
  readonly at: string; readonly decision: CreateGateDecision['kind']; readonly why: string;
  readonly cell?: string; readonly routedTo?: number; readonly branch?: string; readonly title?: string; readonly seat?: string | null;
}

/** Append one row (best effort · bookkeeping never blocks the call). */
export function appendGateRow(stateRoot: string, policy: CreateGatePolicy | null, row: GateLedgerRow): void {
  try {
    const file = join(stateRoot, policy?.ledger ?? FALLBACK_LEDGER);
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(row)}\n`);
  } catch { /* bookkeeping */ }
}

/** The ledger row of one decision (pass rows only when routing was unknown — the rest are noise). */
export function gateRowOf(args: readonly string[], d: CreateGateDecision, author: GateAuthor, now: Date, currentBranch?: string | null): GateLedgerRow | null {
  if (d.kind === 'pass' && !/snapshot/.test(d.why)) return null;
  const parsed = extractPrCreatePayload(args);
  const p = parsed && !parsed.headRef && currentBranch ? { ...parsed, headRef: currentBranch } : parsed;
  return { at: now.toISOString(), decision: d.kind, why: d.why,
    ...(d.kind !== 'refuse' && d.cell ? { cell: d.cell } : {}), ...(d.kind === 'route' ? { routedTo: d.pr } : {}),
    ...(p?.headRef ? { branch: p.headRef } : {}), ...(p?.title ? { title: p.title.slice(0, 160) } : {}), seat: author.seat ?? null };
}
