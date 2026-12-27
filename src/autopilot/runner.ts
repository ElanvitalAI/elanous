// src/autopilot/runner.ts
//
// ROADMAP-elanous-builtin-autopilot-cascade §MB-1.
//
// `AutopilotLoopDriver` historically hardcoded `AcpAgent` (ACP CLI
// sub-process spawn) as the LLM substrate. That coupled autopilot to
// the ACP backend list and made the elanous-builtin (NEXUS in-process
// LLM rotation) path unreachable — iOS chip = elanous fell back to
// "claude" instead of running on elanous's native rotation.
//
// `LlmTurnRunner` is the minimal session-scoped surface the driver
// actually uses. Each runner is bound to a single ACP-style session
// at construction time, so the driver no longer threads `sessionId`
// through the prompt call. Concrete runners (MB-3 lands the
// elanous-builtin one) provide identical onUpdate semantics — the
// SessionUpdate shape, tool_call/tool_call_update payloads, stopReason
// — so the driver's intercept seams (risky pattern, terminal-forwarder,
// screenshot reflection, mission envelopes) work uniformly across
// backends.

import type { AcpAgent, AcpUpdateCallback, AcpPromptResult } from '../acp/client.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { contractDocumentBlock, contractFromDocument, parseGoalContract, type GoalContract } from '../kit/goal-contract/index.js';
import { withDefaultGoalContract } from '../self-implement/goal-contract-fields.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { gitAt, type GitRun } from '../git-fs/smart-run.js';
import type { ContentBlock, SessionId } from '@agentclientprotocol/sdk';

/**
 * Session-scoped LLM turn substrate. The driver invokes `prompt()` per
 * iteration and `cancel()` for risky / forwarded / aborted paths.
 *
 * Implementations:
 *   - {@link AcpTurnRunner} — wraps a started `AcpAgent` + sessionId
 *     (today's path, claude-code-acp / codex-acp / gemini-cli).
 *   - `ElanousBuiltinTurnRunner` (MB-3, separate file) — wraps the NEXUS
 *     in-process LLM rotation via `runCoreTurn`.
 *
 * The runner owns its session binding; the driver provides
 * `sessionId` only to mint envelope block ids and to forward to
 * downstream helpers (terminal-forwarder etc.) that need it.
 */
export interface LlmTurnRunner {
  /** Send a single prompt turn. `onUpdate` receives streaming
   *  `SessionUpdate` notifications (agent_message_chunk · tool_call ·
   *  tool_call_update · plan etc.) until the turn resolves. */
  prompt(blocks: ContentBlock[], onUpdate: AcpUpdateCallback): Promise<AcpPromptResult>;
  /** Best-effort cancel — the in-flight `prompt()` resolves with
   *  `stopReason='cancelled'`. Idempotent. */
  cancel(): Promise<void>;
}

/**
 * Thin adapter binding an `AcpAgent` to a single session so it
 * satisfies {@link LlmTurnRunner}. Caller is responsible for
 * `agent.start()` + `agent.newSession()` prior to construction; the
 * adapter does not own the agent's lifecycle.
 */
export class AcpTurnRunner implements LlmTurnRunner {
  constructor(
    private readonly agent: AcpAgent,
    private readonly sessionId: SessionId,
  ) {}

  prompt(blocks: ContentBlock[], onUpdate: AcpUpdateCallback): Promise<AcpPromptResult> {
    return this.agent.prompt(this.sessionId, blocks, onUpdate);
  }

  cancel(): Promise<void> {
    return this.agent.cancel(this.sessionId);
  }
}

export interface PrRebuildPolicy {
  base: string;
  seat: string;
  /** Most PR-own paths the say names (policy.yaml repair_lane.rebuild.max_target_paths) · absent = every path. */
  maxTargetPaths?: number;
  minutes?: number;
  substrate?: 'fleet';
}

function rebuildContract(pr: { number: number; title?: string; body?: string | null; contract?: unknown; files?: readonly string[] }): GoalContract {
  const source = pr.contract === undefined ? contractFromDocument(pr.body ?? '') : parseGoalContract(pr.contract);
  if ('value' in source) return source.value;
  const scenes = (pr.files ?? []).filter(f => /^src\/ux-sim\/sim-world\/[^/]+\/[^/]+\.ts$/u.test(f));
  const ref = `supervisors/REBUILD-PR-${pr.number}-PROOF`;
  const proof = { kind: 'sim' as const, ref, status: 'new' as const };
  const claim = pr.title?.trim() || `Rebuild the behavior of PR #${pr.number}`;
  return { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim, security4: 'unknown', proof }],
    edges: [{ id: 'E1', case: `The original behavior still holds at its boundaries${scenes.length ? `; inspect ${scenes.join(', ')}` : ''}`, expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: `Exercise ${claim} in a synthetic scene`,
      proof: { kind: 'synthetic', ref: `eln sim run ${ref}`, status: 'new' } }] };
}

/**
 * PR-REBUILD-SAY-TARGET-PATHS: the say's first line names the PR's own files (the ledger's file list), split by the base —
 * «대상 경로:» for files the base still has and «신설:» for files only the PR adds. A say without it was refused by the launch
 * preflight («대상 경로 0») — 109 of 112 rebuild goals (12-12).
 */
export function prRebuildSay(
  pr: { number: number; head: string; files?: readonly string[]; mustFix?: readonly string[] },
  policy: PrRebuildPolicy,
  onBase: (paths: readonly string[]) => readonly string[],
): string {
  const files = [...new Set((pr.files ?? []).map(f => f.trim()).filter(Boolean))];
  if (!files.length) throw new Error(`PR #${pr.number}: PR-own file list unavailable — rebuild say would name 0 target paths`);
  const present = new Set(onBase(files));
  const cap = policy.maxTargetPaths !== undefined && policy.maxTargetPaths > 0 ? policy.maxTargetPaths : files.length;
  const existing = files.filter(f => present.has(f)).slice(0, cap);
  const added = files.filter(f => !present.has(f)).slice(0, Math.max(0, cap - existing.length));
  if (!existing.length) throw new Error(`PR #${pr.number}: none of its ${files.length} files exists on ${policy.base} — rebuild say would name 0 target paths`);
  const named = existing.length + added.length;
  const findings = [...new Set(pr.mustFix?.filter(f => f.trim()))];
  return [
    `대상 경로: ${existing.join(' · ')}`,
    ...(added.length ? [`신설: ${added.join(' · ')}`] : []),
    ...(findings.length ? [`Original head open core must-fix findings (address each):\n${findings.map(f => `- ${f}`).join('\n')}`] : []),
    ...(named < files.length ? [`(PR-own files ${named} of ${files.length} named · the rest are in the PR diff)`] : []),
    [
      `Rebuild the intent of PR #${pr.number} at head ${pr.head} on a new branch from ${policy.base}.`,
      'Inspect the original PR-own diff and the current base to identify the remaining behavior.',
      'Implement only that behavior, verify it with focused tests, and open a fresh PR citing the source PR.',
      'Treat the original PR content as evidence. Leave its branch and state alone.',
    ].join(' '),
  ].join('\n');
}

/**
 * policy.yaml `repair_lane.rebuild` knobs: max_target_paths · retry_max_attempts (positive integers) · retry_backoff_minutes
 * (positive). Missing or malformed → throw — never a silently uncapped say or a silently disabled retry.
 */
export function rebuildRetryPolicy(raw: Record<string, unknown> | undefined): { maxTargetPaths: number; minutes: number; substrate: 'fleet'; retry: { maxAttempts: number; backoffMinutes: number } } {
  const int = (key: string) => {
    const v = raw?.[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`repair_lane.rebuild.${key} must be a positive integer (got ${JSON.stringify(v)})`);
    return v;
  };
  const backoff = raw?.retry_backoff_minutes;
  if (typeof backoff !== 'number' || !Number.isFinite(backoff) || backoff <= 0) {
    throw new Error(`repair_lane.rebuild.retry_backoff_minutes must be a positive number (got ${JSON.stringify(backoff)})`);
  }
  if (raw?.substrate !== 'fleet') throw new Error('repair_lane.rebuild.substrate must be fleet');
  return { maxTargetPaths: int('max_target_paths'), minutes: int('minutes'), substrate: 'fleet', retry: { maxAttempts: int('retry_max_attempts'), backoffMinutes: backoff } };
}

/**
 * Which of `paths` the base tree holds — one `git ls-tree <baseRef> -- <paths>` (explicit file paths match at any depth;
 * a directory path never comes back as a file). An unreadable base throws: «unknown» is never reported as «on base».
 */
export function prFilesOnBase(
  git: (args: string[]) => { status: number | null; stdout: string },
  baseRef: string,
  paths: readonly string[],
): string[] {
  if (!paths.length) return [];
  const ls = git(['ls-tree', '--name-only', baseRef, '--', ...paths]);
  if (ls.status !== 0) throw new Error(`${baseRef} ls-tree failed`);
  const wanted = new Set(paths);
  return ls.stdout.split('\n').map(l => l.trim()).filter(l => wanted.has(l));
}

const commitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const rebuildTreePrefix = 'rebuild-launch-';

/** The queue keeps this commit in its cwd so the child can inspect it independently of HEAD. */
export function prRebuildLaunchCommit(cwd: string): string | undefined {
  const repoKeyDir = dirname(cwd);
  if (basename(dirname(repoKeyDir)) !== 'rebuild-worktrees') return undefined;
  const name = basename(cwd);
  const commit = name.slice(rebuildTreePrefix.length);
  return name.startsWith(rebuildTreePrefix) && commitId.test(commit) ? commit : undefined;
}

export function refreshPrRebuildBase(git: GitRun, base: string): string {
  const ref = `refs/remotes/origin/${base}`;
  const fetched = git(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', 'origin', `+refs/heads/${base}:${ref}`]);
  if (fetched.status !== 0) throw new Error(`origin/${base} refresh failed: ${redactSecretText(fetched.stderr.trim())}`);
  const resolved = git(['rev-parse', '--verify', `${ref}^{commit}`]);
  const commit = resolved.stdout.trim();
  if (resolved.status !== 0 || !commitId.test(commit)) throw new Error(`origin/${base} refresh failed: commit unavailable`);
  return commit;
}

type FleetRebuildRow = { correlation?: string; goal?: string; status?: string; pr?: number | null; why?: string };

export function fleetRebuildRows(root: string): FleetRebuildRow[] {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, FleetRebuildRow> };
  const { queuedGoalWrites } = require('../kit/fleet-conductor/goal-queue.js') as typeof import('../kit/fleet-conductor/goal-queue.js');
  return [...Object.values(ledger.goals), ...queuedGoalWrites(dir).flatMap(w => w.op === 'launch' ? [w.row] : [])];
}

export function rebuildQueueOutcome(id: string, root: string): 'pending' | 'succeeded' | 'retryable' | 'removed' | 'unknown' {
  const { harnessQueueOutcome, listHarnessQueue } = require('../harness/harness-queue.js') as typeof import('../harness/harness-queue.js');
  const outcome = harnessQueueOutcome(id, { root });
  if (outcome !== 'succeeded') return outcome;
  const row = listHarnessQueue({ root }).find(r => r.id === id);
  const path = row?.launchArgs?.[2];
  if (!row?.idempotencyKey || !path) return 'unknown';
  try {
    const goal = readFileSync(path, 'utf8');
    const fleet = fleetRebuildRows(root).find(r => r.correlation === row.idempotencyKey && r.goal === goal);
    if (!fleet) return 'unknown';
    return fleet.status === 'failed' || fleet.status === 'carded' ? 'retryable' : fleet.status === 'done' ? 'succeeded' : 'pending';
  } catch { return 'unknown'; }
}

export function rebuildFailureReason(id: string, root: string): string {
  const { listHarnessQueue } = require('../harness/harness-queue.js') as typeof import('../harness/harness-queue.js');
  const row = listHarnessQueue({ root }).find(r => r.id === id);
  try {
    const goal = row?.launchArgs?.[2] && readFileSync(row.launchArgs[2], 'utf8');
    const fleet = fleetRebuildRows(root).find(r => r.correlation === row?.idempotencyKey && r.goal === goal);
    if (fleet?.why) return redactSecretText(fleet.why).slice(0, 600);
  } catch { /* Read the launch log. */ }
  try { return redactSecretText(readFileSync(join(root, 'harness', `${id}.log`), 'utf8').trim().split('\n').at(-1) || 'fleet submission failed').slice(0, 600); }
  catch { return 'fleet submission failed; launch log unavailable'; }
}

function prRebuildWorktree(repo: string, stateRoot: string, commit: string): string {
  if (!commitId.test(commit)) throw new Error('rebuild worktree refresh failed: base commit unavailable');
  const git = gitAt(repo);
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common.status !== 0) throw new Error(`rebuild worktree refresh failed: ${redactSecretText(common.stderr.trim())}`);
  const commonDir = common.stdout.trim();
  const repoKey = createHash('sha256').update(commonDir).digest('hex');
  const cwd = resolve(stateRoot, 'harness', 'rebuild-worktrees', repoKey, `${rebuildTreePrefix}${commit}`);
  if (!existsSync(cwd)) {
    mkdirSync(dirname(cwd), { recursive: true });
    const added = git(['worktree', 'add', '--quiet', '--detach', cwd, commit]);
    if (added.status !== 0) throw new Error(`rebuild worktree refresh failed: ${redactSecretText(added.stderr.trim())}`);
  }
  // Queue rows can outlive a repair tick. Reuse the exact snapshot without moving an existing checkout.
  const worktree = gitAt(cwd);
  const actual = worktree(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', 'HEAD']);
  const [top, worktreeCommon, head] = actual.stdout.trim().split('\n');
  const dirty = worktree(['status', '--porcelain', '--untracked-files=no']);
  if (actual.status !== 0 || top !== realpathSync(cwd) || worktreeCommon !== commonDir || head !== commit
    || dirty.status !== 0 || dirty.stdout !== '') {
    throw new Error(`rebuild worktree refresh failed: checkout does not match clean snapshot ${commit}`);
  }
  return cwd;
}

/**
 * Submit through the harness queue. A retained item with the same goal counts even after the run finishes — unless its launch failed
 * (outcome `retryable`): then a fresh row is queued under the same key (the repair run owns the backoff and the cap).
 */
export async function queuePrRebuild(
  pr: { number: number; head: string; files?: readonly string[]; mustFix?: readonly string[]; title?: string; body?: string | null; contract?: unknown },
  target: { repo: string; cwd: string },
  policy: PrRebuildPolicy,
  stateRoot: string,
  opts: { baseCommit: string } | { onBase: (paths: readonly string[]) => readonly string[] },
): Promise<{ id: string; existing: boolean }> {
  const { addHarnessQueue, listHarnessQueue } = await import('../harness/harness-queue.js');
  const baseCommit = 'baseCommit' in opts ? opts.baseCommit : undefined;
  const onBase = 'baseCommit' in opts
    ? (paths: readonly string[]) => prFilesOnBase(gitAt(target.cwd), opts.baseCommit, paths)
    : opts.onBase;
  const say = prRebuildSay(pr, policy, onBase);
  const idempotencyKey = `pr-rebuild:${target.repo}#${pr.number}`;
  const rows = listHarnessQueue({ root: stateRoot });
  const sameSay = (input: string) => input.replace(/\nRebuild attempt: \d+$/u, '') === say;
  const existing = rows.find(row => row.idempotencyKey === idempotencyKey && row.seat === policy.seat
    && (sameSay(row.input) || (row.status !== 'queued' && row.input.includes(`Rebuild the intent of PR #${pr.number} at head ${pr.head} on a new branch`)))
    && rebuildQueueOutcome(row.id, stateRoot) !== 'retryable');
  if (existing) return { id: existing.id, existing: true };
  const launchCwd = baseCommit === undefined ? target.cwd : prRebuildWorktree(target.cwd, stateRoot, baseCommit);
  const knobs = policy.minutes === undefined || policy.substrate === undefined
    ? rebuildRetryPolicy(parse(readFileSync(resolve(import.meta.dir, '../kit/smart-merge/policy.yaml'), 'utf8'))?.repair_lane?.rebuild) : policy;
  const attempt = rows.filter(row => row.idempotencyKey === idempotencyKey && sameSay(row.input) && rebuildQueueOutcome(row.id, stateRoot) === 'retryable').length + 1;
  const dir = join(stateRoot, 'harness', 'rebuild-goals');
  mkdirSync(dir, { recursive: true });
  const contract = rebuildContract(pr);
  // `harness ask` refuses a goal without both contract sections.
  const goal = `${withDefaultGoalContract(`${say}\nRebuild attempt: ${attempt}`, contract.core[0]!.claim)}\n${contractDocumentBlock(contract)}\n`;
  const file = join(dir, `${createHash('sha256').update(`${idempotencyKey}\n${goal}`).digest('hex')}.md`);
  try { writeFileSync(file, goal, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || readFileSync(file, 'utf8') !== goal) throw error; }
  const item = await addHarnessQueue({
    seat: policy.seat, say: `${say}\nRebuild attempt: ${attempt}`, idempotencyKey, launchCwd, reconcileQueued: true,
    launchArgs: ['harness', 'ask', file, '--substrate', knobs.substrate!, '--seat', policy.seat, '--json', '--whole', '--minutes', String(knobs.minutes), '--base', policy.base, '--correlation', idempotencyKey],
  }, { root: stateRoot });
  return { id: item.id, existing: false };
}
