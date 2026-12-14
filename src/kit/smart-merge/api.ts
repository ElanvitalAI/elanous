/**
 * kit/smart-merge — the ONE public API for «bring a PR onto main» (SMART-MERGE-ONE · 대표 11-29 21:3x · 21:4x · 22:0x).
 *
 * S: smart-merge lived in six places (src/git-smart · `eln land smart-merge` · pr-land-conflict-merge · scripts/smart-merge-dry
 *    · scripts/smart-merge/resync-shadow · legacy train-manager.py main_merge) and 85 conflicted PRs still waited on hands.
 * C: the ladder (rerere → structural → LLM → card) and the revert guard already existed; callers re-wired them their own way.
 * A: one door — refresh(req) · resolve(...) · guard(...) · deletionLines(...) · SmartMergeResult — and one policy file
 *    (policy.yaml: LLM cap · incident). Callers: `eln land smart-merge` (hands · TA · ops tools), the land graph finisher
 *    (REFRESH · STACK rebuild · LLM capsule · stale-base / merge-conflict refusals), the train-manager PR triage (class c).
 *    Observation: every run logs category `smart-merge` (event = result). Failure = one author case (kit/incident).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { debug } from '../../debug/log.js';
import { runLadderLlm, runLadderSync, type FileConflict, type LadderResult, type LlmResolve } from './conflict-ladder.js';
import { revertGuard, type OwnChange, type RevertGuardResult } from './revert-guard.js';
import { smartRefresh, smartRefreshSync, llmCapExceeded, type LlmCap, type SmartRefreshInput, type SmartRefreshResult } from './smart-refresh.js';
import { judgeDeletions, type DeletionVerdict } from './deletion-lines.js';
import { detectStaleBaseRevert, parseDeclaredRemovals, type RevertHit } from '../../land-guard/stale-base-revert.js';

import { identityAt, loadReceiptIdentityPolicy } from '../receipt-identity/index.js';

export interface ResolutionPatch {
  ownDiffId: string;
  patch: string;
  patchSha256: string;
  reviewRequired: boolean;
}

const patchDigest = (patch: string) => createHash('sha256').update(patch, 'utf8').digest('hex');
const sha = /^[a-f0-9]{40}$/u;

function resolutionIdentity(git: GitRun, main: string, head: string): string | null {
  if (!sha.test(main) || !sha.test(head)) return null;
  const base = git(['merge-base', main, head]);
  if (base.status !== 0 || !sha.test(base.stdout.trim())) return null;
  const own = identityAt(git, head, base.stdout.trim(), loadReceiptIdentityPolicy());
  return own.ok ? own.patchId : null;
}

/** Store the exact binary-capable delta from the measured main to the verified tree. */
export function resolutionPatch(git: GitRun, main: string, head: string, merged: string, reviewRequired: boolean): ResolutionPatch | null {
  const ownDiffId = resolutionIdentity(git, main, head);
  if (!ownDiffId || !sha.test(merged)) return null;
  const diff = git(['diff', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', main, merged]);
  if (diff.status !== 0) return null;
  return { ownDiffId, patch: diff.stdout, patchSha256: patchDigest(diff.stdout), reviewRequired };
}

/** Recreate a merge input from the receipt without touching the checkout or the PR ref. */
export function materializeResolution(git: GitRun, scratch: string, main: string, head: string, resolution: ResolutionPatch): string | null {
  if (resolution.reviewRequired !== false || typeof resolution.patch !== 'string' ||
      patchDigest(resolution.patch) !== resolution.patchSha256 ||
      resolutionIdentity(git, main, head) !== resolution.ownDiffId) return null;
  const dir = mkdtempSync(join(scratch, 'resolution-'));
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') };
    if (git(['read-tree', main], { env }).status !== 0) return null;
    if (resolution.patch && git(['apply', '--cached', '--binary', '--whitespace=nowarn', '-'], { env, input: resolution.patch }).status !== 0) return null;
    const tree = git(['write-tree'], { env });
    if (tree.status !== 0 || !sha.test(tree.stdout.trim())) return null;
    const merge = git([...SMART_MERGE_IDENTITY, 'commit-tree', tree.stdout.trim(), '-p', main, '-p', head, '-m', 'Smart merge resolution']);
    return merge.status === 0 && sha.test(merge.stdout.trim()) ? merge.stdout.trim() : null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export type SmartMergeResult = SmartRefreshResult;
export type { LlmCap, FileConflict, LadderResult, LlmResolve, RevertGuardResult, DeletionVerdict, RevertHit };

export interface SmartMergePolicy {
  llmCap: LlmCap;
  incident: { domain: string; severity: string; by: string; caseResults: string[]; genuineRevertClass: string };
  historyDepth: number;
}
export const POLICY_PATH = join(import.meta.dir, 'policy.yaml');
/** policy.yaml → typed policy · null when missing / malformed (callers then run without the LLM step). */
export function loadSmartMergePolicy(path = POLICY_PATH): SmartMergePolicy | null {
  try {
    const y = parseYaml(readFileSync(path, 'utf8')) as Record<string, any>;
    const c = y?.llm_cap; const i = y?.incident;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    const cap = { maxHunkLines: num(c?.max_hunk_lines), maxFiles: num(c?.max_files), maxHunks: num(c?.max_hunks) };
    if (y?.schema !== 'smart-merge-policy/1' || cap.maxHunkLines === null || cap.maxFiles === null || cap.maxHunks === null) return null;
    if (typeof i?.domain !== 'string' || !Array.isArray(i?.case_results)) return null;
    return {
      llmCap: cap as LlmCap,
      incident: { domain: i.domain, severity: String(i.severity ?? 'P2'), by: String(i.by ?? 'train-manager'), caseResults: i.case_results.map(String), genuineRevertClass: String(i.genuine_revert_class ?? 'stale-base-revert') },
      historyDepth: num(y?.deletion_lines?.history_depth) ?? 30,
    };
  } catch { return null; }
}

/** A hand works on `branch` in a worktree of `repo` (uncommitted tracked changes, or local commits not on the PR head). */
export function handBusy(repo: string, branch: string, head: string, git: (cwd: string) => GitRun = gitAt): string | null {
  const g = git(repo);
  const r = g(['worktree', 'list', '--porcelain']);
  if (r.status !== 0) return null;
  let path = '';
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) {
      const w = git(path);
      if (w(['status', '--porcelain', '--untracked-files=no']).stdout.trim()) return `hand worktree ${path} has uncommitted changes on ${branch}`;
      const local = w(['rev-parse', 'HEAD']).stdout.trim();
      if (local && local !== head && w(['merge-base', '--is-ancestor', local, head]).status !== 0) return `hand worktree ${path} has commits on ${branch} not pushed to the PR head`;
    }
  }
  return null;
}

export interface SmartMergeRequest extends Omit<SmartRefreshInput, 'llmCap' | 'handBusy'> {
  /** Run the LLM step (capsule / train-manager) with this resolver · absent = sync ladder only. */
  llm?: LlmResolve;
  /** Policy override (tests) · default policy.yaml. */
  policy?: SmartMergePolicy | null;
  /** Skip the hand-busy check (sims inject their own via handBusyCheck). */
  handBusyCheck?: () => string | null;
  /** Who called (logs / incident `by`). */
  caller?: string;
}

const log = (req: SmartMergeRequest, r: SmartMergeResult) => {
  try { debug.log('smart-merge', r.result, { pr: req.pr, head: req.head.slice(0, 12), caller: req.caller ?? 'unknown', ...('why' in r ? { why: r.why.slice(0, 200) } : {}), ...('llmCapped' in r && r.llmCapped ? { llmCapped: r.llmCapped } : {}), ...('featureClash' in r && r.featureClash ? { featureClash: true } : {}) }); } catch { /* observation never changes the result */ }
};

/** refresh(pr): rebuild-or-merge onto main · ladder (rerere → structural → LLM within the cap) · revert guard · plain push. */
export async function refresh(req: SmartMergeRequest): Promise<SmartMergeResult> {
  const policy = req.policy === undefined ? loadSmartMergePolicy() : req.policy;
  const busy = req.handBusyCheck ?? (() => handBusy(req.repo, req.branch, req.head.toLowerCase(), req.gitFor));
  const base: SmartRefreshInput = { ...req, handBusy: busy };
  // An unreadable policy never widens the LLM step: no policy → no LLM.
  const r = req.llm && policy ? await smartRefresh({ ...base, llm: req.llm, llmCap: policy.llmCap }) : smartRefreshSync(base);
  log(req, r);
  return r;
}
/** In-tick (sync) refresh: rerere + structural only · LLM-needing hunks → `needs-llm`. */
export function refreshSync(req: Omit<SmartMergeRequest, 'llm'>): SmartMergeResult {
  const busy = req.handBusyCheck ?? (() => handBusy(req.repo, req.branch, req.head.toLowerCase(), req.gitFor));
  const r = smartRefreshSync({ ...req, handBusy: busy });
  log(req, r);
  return r;
}

/** resolve: the ladder on a stopped worktree — structural always · LLM only within the cap. */
export async function resolve(git: GitRun, worktree: string, o: { llm?: LlmResolve; cap?: LlmCap } = {}): Promise<LadderResult & { llmCapped?: string }> {
  const s = runLadderSync(git, worktree);
  if (!s.remaining.length || !o.llm) return s;
  const capped = o.cap ? llmCapExceeded(s.remaining, o.cap) : null;
  if (capped) return { ...s, llmCapped: capped };
  const l = await runLadderLlm(git, worktree, s.remaining, o.llm);
  return { resolved: [...s.resolved, ...l.resolved], remaining: l.remaining };
}

/** guard: the result may remove from main only what the PR itself removes. */
export function guard(repo: string, o: { mainRef: string; result: string; minLines?: number } & OwnChange): RevertGuardResult {
  return revertGuard(gitAt(repo), o);
}

/**
 * deletionLines(pr): the stale-base-revert check on main+head, with hits the PR intends turned into declaration lines.
 * ok = nothing left refused (after the generated lines) · genuine = real reverts (the refusal stays).
 */
export function deletionLines(repo: string, o: { mainRef: string; head: string; body?: string | null; windowHours?: number; policy?: SmartMergePolicy | null }): DeletionVerdict & { ok: boolean; card?: string } {
  const declared = parseDeclaredRemovals(o.body ?? '');
  const r = detectStaleBaseRevert(repo, o.mainRef, o.head, { declared, ...(o.windowHours ? { windowHours: o.windowHours } : {}) });
  if (r.ok) return { intended: [], genuine: [], lines: [], ok: true };
  const policy = o.policy === undefined ? loadSmartMergePolicy() : o.policy;
  const v = judgeDeletions(gitAt(repo), { mainRef: o.mainRef, head: o.head, hits: r.hits, historyDepth: policy?.historyDepth ?? 30 });
  return { ...v, ok: v.genuine.length === 0, ...(v.genuine.length ? { card: r.card } : {}) };
}

/** Results that are a case for the author (policy incident.case_results) — the rest retry by themselves. */
export function isCase(r: SmartMergeResult, policy = loadSmartMergePolicy()): boolean {
  return (policy?.incident.caseResults ?? ['conflict', 'guard', 'needs-force', 'needs-llm', 'error']).includes(r.result);
}
/** The kit/incident raise input for a failed run (one case per PR · key names the fault, not the watcher). */
export function caseFor(pr: number, owner: string | null, r: SmartMergeResult, policy = loadSmartMergePolicy()): { key: string; owner: string | null; severity: string; detail: string; by: string; why: string } {
  const detail = 'card' in r ? r.card : 'why' in r ? r.why : 'files' in r ? `needs LLM: ${r.files.join(', ')}` : r.result;
  const feature = 'featureClash' in r && r.featureClash;
  return { key: `pr-${pr}-smart-merge`, owner, severity: policy?.incident.severity ?? 'P2', by: policy?.incident.by ?? 'train-manager',
    detail: detail.slice(0, 3000), why: feature ? 'feature decision needed — both authors and the cells\' coordinator' : `smart-merge ${r.result} — the ladder could not finish; the author resolves` };
}
