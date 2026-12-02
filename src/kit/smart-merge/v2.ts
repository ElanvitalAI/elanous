// kit/smart-merge/v2 — SMART-MERGE-V2 (0.4.5 P1 OP · 대표 11-29 22:5x).
//
// Five unified mechanisms over the existing smart-merge & security-4 contracts (every threshold lives in policy.yaml `v2:`):
//   1. Delta identity by git stable patch-id: dedupes duplicate patch-ids, carries passing receipts across main moves and
//      restarts (preserving current fail verdicts), never falling back to synthetic file/head hashes.
//   2. Four conflict resolution recipes: generated (regenerate) · lockfile (reinstall) · append (union) · semantic (narrow
//      repair run followed by mandatory re-judgment; failure parks only that delta with rejudgeRequired).
//   3. Speculative merge queue candidate branch: assembles real candidate commits/branches via assembleCandidate; whenever
//      main moves concurrently, restacks ONLY the candidate branch, aborts on restack failure, and re-runs gate+judgment
//      on any updated candidateHead before write/land.
//   4. Disjoint judged-passing delta bundle PR: re-packs disjoint judged-passing deltas with Source-PR / Source-Patch-Id /
//      Source-Cell trailers, runs gate + judgment on the assembled candidateHead, lands once, and auto-closes original PRs
//      ONLY after landing succeeds (retrying landed-but-unclosed originals on restart).
//      Guards: only judged-passing deltas · semantic repairs require re-judgment · security-4 paths are NEVER bundled.
//   5. Hotspot serial train + structural repair cell: overlapping hotspot deltas ride the serial train; repeated hotspot
//      contention records a structural repair cell proposal.
//
// Durable restart ledger (statePath): flushed incrementally after every receipt, park, bundle write, landing, and source
// PR close, plus startup remote-state reconciliation for crash recovery between external landing and state persistence.
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { gitAt, SMART_MERGE_IDENTITY, type GitRun } from '../../git-fs/smart-run.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { SHA40, stablePatchId } from './delta.js';

export const SMART_MERGE_V2_POLICY_PATH = join(import.meta.dir, 'policy.yaml');

export interface SmartMergeV2Policy {
  readonly maxBundleDeltas: number;
  readonly hotspotOverlapMin: number;
  readonly maxRestackRetries: number;
  readonly structuralRepairMinHits: number;
  readonly generatedPatterns: readonly string[];
  readonly lockfilePaths: readonly string[];
  readonly appendPatterns: readonly string[];
}

export function parseSmartMergeV2Policy(text: string): SmartMergeV2Policy {
  const raw = parse(text) as Record<string, unknown> | null;
  if (!raw || raw.schema !== 'smart-merge-policy/1') {
    throw new Error('smart-merge v2 policy: schema must be smart-merge-policy/1');
  }
  const v2 = raw.v2 as Record<string, unknown> | undefined;
  if (!v2 || typeof v2 !== 'object' || Array.isArray(v2)) {
    throw new Error('smart-merge v2 policy: v2 mapping is required');
  }
  const intPos = (v: unknown, k: string): number => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
      throw new Error(`smart-merge v2 policy: v2.${k} must be a positive integer`);
    }
    return v;
  };
  const strList = (v: unknown, k: string): string[] => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) {
      throw new Error(`smart-merge v2 policy: v2.${k} must be a string list`);
    }
    return v.map((x) => x.trim());
  };
  return {
    maxBundleDeltas: intPos(v2.max_bundle_deltas, 'max_bundle_deltas'),
    hotspotOverlapMin: intPos(v2.hotspot_overlap_min, 'hotspot_overlap_min'),
    maxRestackRetries: intPos(v2.max_restack_retries, 'max_restack_retries'),
    structuralRepairMinHits: intPos(v2.structural_repair_min_hits, 'structural_repair_min_hits'),
    generatedPatterns: strList(v2.generated_patterns, 'generated_patterns'),
    lockfilePaths: strList(v2.lockfile_paths, 'lockfile_paths'),
    appendPatterns: strList(v2.append_patterns, 'append_patterns'),
  };
}

export function loadSmartMergeV2Policy(path = SMART_MERGE_V2_POLICY_PATH): SmartMergeV2Policy {
  return parseSmartMergeV2Policy(readFileSync(path, 'utf8'));
}

// ── Pattern, Patch-ID & Real Git Candidate Assembly Helpers ─────────────────────────────────────────────────────────

function matchPattern(file: string, pattern: string): boolean {
  const normFile = file.replace(/^\.?\//u, '');
  const normPat = pattern.replace(/^\.?\//u, '');
  if (normPat.endsWith('/**')) {
    const prefix = normPat.slice(0, -3);
    return normFile === prefix || normFile.startsWith(`${prefix}/`);
  }
  return normFile === normPat;
}

/** Stable git patch-id (`git patch-id --stable` via smart-run seam). Fails closed on empty diff or git failure. */
export function computeDeltaPatchId(diffText: string, git: GitRun = gitAt(tmpdir())): string {
  const id = stablePatchId(git, diffText);
  if (!id) throw new Error('smart-merge v2: cannot derive git stable patch-id from empty or invalid diff');
  return id;
}

/** Assemble a real bundle branch & commit on top of `baseMain` by squash-merging each resolved delta head with trailers. */
export function gitAssembleBundleCandidate(
  git: GitRun,
  input: {
    readonly branch: string;
    readonly baseMain: string;
    readonly deltas: readonly { readonly pr: number; readonly head: string; readonly patchId: string }[];
    readonly trailers: readonly string[];
  },
): { readonly ok: true; readonly candidateHead: string } | { readonly ok: false; readonly reason: string } {
  if (!SHA40.test(input.baseMain.toLowerCase())) {
    return { ok: false, reason: `invalid baseMain SHA: ${input.baseMain}` };
  }
  // Assemble inside an isolated temporary worktree so tracked, untracked, and .gitignore'd caller files are never touched.
  const wtRoot = mkdtempSync(join(tmpdir(), 'smart-merge-v2-wt-'));
  const wtDir = join(wtRoot, 'wt');
  let added = false;
  try {
    const wa = git(['worktree', 'add', '--force', '--detach', wtDir, input.baseMain]);
    if (wa.status !== 0) {
      return { ok: false, reason: `isolated worktree add from ${input.baseMain.slice(0, 12)} failed: ${wa.stderr || wa.stdout}`.trim() };
    }
    added = true;
    for (const d of input.deltas) {
      // 3-way merge each delta head sequentially, then collapse onto baseMain so multi-delta bundles commit cleanly.
      const m = git(['-C', wtDir, ...SMART_MERGE_IDENTITY, '-c', 'commit.gpgsign=false', 'merge', '-q', '--no-edit', d.head]);
      if (m.status !== 0) {
        git(['-C', wtDir, 'merge', '--abort']);
        return { ok: false, reason: `merge PR #${d.pr} (${d.head.slice(0, 12)}) failed: ${m.stderr || m.stdout}`.trim() };
      }
    }
    const rs = git(['-C', wtDir, 'reset', '-q', '--soft', input.baseMain]);
    if (rs.status !== 0) {
      return { ok: false, reason: `bundle reset onto ${input.baseMain.slice(0, 12)} failed: ${rs.stderr || rs.stdout}`.trim() };
    }
    const msg = [`bundle(smart-merge-v2): ${input.deltas.map((d) => `#${d.pr}`).join(' ')}`, '', ...input.trailers].join('\n');
    const cm = git(['-C', wtDir, ...SMART_MERGE_IDENTITY, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', msg]);
    if (cm.status !== 0) {
      return { ok: false, reason: `bundle commit failed: ${cm.stderr || cm.stdout}`.trim() };
    }
    const rev = git(['-C', wtDir, 'rev-parse', 'HEAD']);
    const candidateHead = rev.stdout.trim().toLowerCase();
    if (rev.status !== 0 || !SHA40.test(candidateHead)) {
      return { ok: false, reason: 'failed to read assembled bundle commit SHA' };
    }
    // Refuse updating a branch currently checked out in ANY worktree of this repo to prevent HEAD/index drift.
    const targetRef = `refs/heads/${input.branch}`;
    const wtList = git(['worktree', 'list', '--porcelain']);
    if (wtList.status === 0) {
      const checkedOutElsewhere = wtList.stdout
        .split(/\r?\n/u)
        .some((line) => line.startsWith('branch ') && line.slice('branch '.length).trim() === targetRef);
      if (checkedOutElsewhere) {
        return { ok: false, reason: `refusing update-ref on branch ${input.branch} checked out in a worktree` };
      }
    }
    const sym = git(['symbolic-ref', '-q', 'HEAD']);
    if (sym.status === 0 && sym.stdout.trim() === targetRef) {
      return { ok: false, reason: `refusing update-ref on currently checked-out branch ${input.branch}` };
    }
    const refUp = git(['update-ref', targetRef, candidateHead]);
    if (refUp.status !== 0) {
      return { ok: false, reason: `update-ref refs/heads/${input.branch} failed: ${refUp.stderr || refUp.stdout}`.trim() };
    }
    return { ok: true, candidateHead };
  } finally {
    if (added) {
      git(['worktree', 'remove', '--force', wtDir]);
    }
    rmSync(wtRoot, { recursive: true, force: true });
  }
}

// ── Core Domain Types ───────────────────────────────────────────────────────────────────────────────────────────────

export type ConflictKind = 'generated' | 'lockfile' | 'append' | 'semantic';

export interface SmartMergeV2Delta {
  readonly pr: number;
  readonly head: string;
  readonly cell?: string | null;
  readonly files: readonly string[];
  /** Explicit git `stablePatchId` (40-hex), or omitted when `diffText` is supplied for git calculation. */
  readonly patchId?: string;
  readonly diffText?: string;
  /** Prior judgment state of this delta. Only `'pass'` deltas may enter a bundle PR. */
  readonly judged: 'pass' | 'pending' | 'fail';
  /** Prior receipt id attached to this delta (if any). */
  readonly receiptId?: string | null;
  /** Optional explicit conflict paths injected or detected against main. */
  readonly conflictFiles?: readonly string[];
  /** Optional explicit security-4 flag (also auto-detected via security4Hits(files)). */
  readonly security4?: boolean;
}

export interface ReceiptRecord {
  readonly patchId: string;
  readonly receiptId: string;
  readonly judged: 'pass' | 'fail';
  readonly sourcePr: number;
  readonly recordedAt: string;
}

export interface ConflictResolutionOutcome {
  readonly pr: number;
  readonly kind: ConflictKind;
  readonly files: readonly string[];
  readonly resolved: boolean;
  readonly rejudgeRequired: boolean;
  readonly rejudgeVerdict?: 'pass' | 'fail';
  readonly newHead?: string;
  readonly reason: string;
}

export interface BundlePrRecord {
  readonly bundlePr: number;
  readonly candidateBranch: string;
  readonly candidateHead?: string;
  readonly baseMain: string;
  readonly sourcePrs: readonly number[];
  readonly trailers: readonly string[];
  readonly gateVerdict: 'pass' | 'fail';
  readonly judgeVerdict: 'pass' | 'fail';
  readonly written: boolean;
  readonly landed: boolean;
  readonly closedSourcePrs: readonly number[];
  readonly error?: string;
}

export interface StructuralRepairCell {
  readonly file: string;
  readonly hittingPrs: readonly number[];
  readonly suggestedCellId: string;
  readonly reason: string;
}

export interface SmartMergeV2Event {
  readonly at: string;
  readonly kind:
    | 'receipt-carried'
    | 'receipt-carry-rejected'
    | 'duplicate-patch-id'
    | 'conflict-resolved'
    | 'conflict-parked'
    | 'semantic-rejudged'
    | 'candidate-assembled'
    | 'candidate-restacked'
    | 'candidate-restack-failed'
    | 'security4-isolated'
    | 'bundle-created'
    | 'bundle-reused'
    | 'bundle-write-failed'
    | 'bundle-landed'
    | 'source-pr-closed'
    | 'source-pr-close-failed'
    | 'serial-train-landed'
    | 'structural-repair-proposed'
    | 'restart-skipped-landed'
    | 'remote-reconciled';
  readonly pr?: number;
  readonly detail: string;
  readonly data?: Record<string, unknown>;
}

export interface SmartMergeV2Metrics {
  readonly conflictParked: number;
  readonly conflictsTotal: number;
  readonly conflictsAutoResolved: number;
  readonly autoResolveRate: number;
  readonly carryEligible: number;
  readonly carryHits: number;
  readonly carryRate: number;
  readonly restacks: number;
  readonly gatesRun: number;
  readonly judgmentsRun: number;
}

export interface SmartMergeV2PersistedState {
  readonly schema: 1;
  readonly receiptsByPatchId: Record<string, ReceiptRecord>;
  readonly landedPrs: number[];
  readonly closedPrs: number[];
  readonly landedBundleByPr: Record<string, number>;
  readonly parkedPrs: Record<string, { readonly pr: number; readonly head: string; readonly kind: ConflictKind; readonly rejudgeRequired: boolean; readonly reason: string }>;
  readonly hotspotHitCounts: Record<string, number[]>;
  readonly bundles: BundlePrRecord[];
}

export interface SmartMergeV2Ports {
  readonly now?: () => Date;
  /** Optional git runner bound to repo cwd (used by default stablePatchId computation). */
  readonly git?: GitRun;
  /** Optional patch-id resolver over unified diff text; defaults to `stablePatchId(git ?? gitAt(tmpdir()), diff)`. */
  readonly computePatchId?: (diffText: string) => string | null;
  /** Current origin/main head SHA (may advance concurrently mid-run to trigger speculative candidate restack). */
  readonly currentMainHead: () => string;
  /** Required remote reconciliation against PR/branch state after a crash or incomplete write. Must explicitly return ok=true. */
  readonly reconcileRemoteState: (input: {
    readonly bundles: readonly BundlePrRecord[];
    readonly prs: readonly number[];
  }) => {
    readonly ok: boolean;
    readonly error?: string;
    readonly landedPrs?: readonly number[];
    readonly closedPrs?: readonly number[];
    readonly landedBundles?: readonly number[];
    readonly closedBundles?: readonly number[];
    readonly openBundles?: readonly BundlePrRecord[];
  };
  /** Optional hook to update an existing open unlanded bundle PR head/trailers when resuming after crash/transient fail. */
  readonly updateBundlePr?: (input: {
    readonly bundlePr: number;
    readonly branch: string;
    readonly candidateHead: string;
    readonly baseMain: string;
    readonly sourcePrs: readonly number[];
    readonly trailers: readonly string[];
  }) => { readonly ok: boolean; readonly error?: string };
  /** Assemble real git candidate commit(s) for a bundle/solo PR on top of `baseMain`. */
  readonly assembleCandidate: (input: {
    readonly branch: string;
    readonly baseMain: string;
    readonly deltas: readonly { readonly pr: number; readonly head: string; readonly patchId: string }[];
    readonly trailers: readonly string[];
  }) => { readonly ok: true; readonly candidateHead: string } | { readonly ok: false; readonly reason: string };
  /** Optional conflict resolver per recipe kind. Returns `{ ok, newHead?, resolvedPatchId?, resolvedDiffText?, reason }`. */
  readonly resolveConflict: (input: {
    readonly delta: SmartMergeV2Delta;
    readonly kind: ConflictKind;
    readonly files: readonly string[];
  }) => {
    readonly ok: boolean;
    readonly newHead?: string;
    readonly resolvedPatchId?: string;
    readonly resolvedDiffText?: string;
    readonly reason: string;
  };
  /** Mandatory re-judgment after semantic conflict repair (and for unjudged deltas). */
  readonly rejudge: (delta: SmartMergeV2Delta, head: string) => 'pass' | 'fail';
  /** Restack the speculative candidate branch onto a new main head (preserving all deltas). */
  readonly restackCandidate: (input: {
    readonly branch: string;
    readonly fromMain: string;
    readonly toMain: string;
    readonly prs: readonly number[];
    readonly deltas: readonly { readonly pr: number; readonly head: string; readonly patchId: string }[];
    readonly trailers: readonly string[];
  }) => { readonly ok: true; readonly candidateHead: string } | { readonly ok: false; readonly candidateHead?: string; readonly reason?: string };
  /** Run 1 gate on an assembled candidate (bundle or solo/serial PR). */
  readonly gateCandidate: (input: { readonly candidateHead: string; readonly prs: readonly number[]; readonly lane: 'bundle' | 'serial' | 'security4' }) => 'pass' | 'fail';
  /** Run 1 judgment on an assembled candidate. */
  readonly judgeCandidate: (input: { readonly candidateHead: string; readonly prs: readonly number[]; readonly lane: 'bundle' | 'serial' | 'security4' }) => 'pass' | 'fail';
  /** Create / write the bundle PR with trailers and verified assembled `candidateHead`. */
  readonly writeBundlePr: (input: {
    readonly branch: string;
    readonly candidateHead: string;
    readonly baseMain: string;
    readonly sourcePrs: readonly number[];
    readonly trailers: readonly string[];
  }) => { readonly ok: true; readonly bundlePr: number } | { readonly ok: false; readonly error: string };
  /** Land the bundle PR or a solo/serial PR onto main at `baseMain` with exact tested `candidateHead`. */
  readonly landPr: (input: { readonly pr: number; readonly candidateHead: string; readonly lane: 'bundle' | 'serial' | 'security4'; readonly baseMain: string }) => { readonly ok: boolean; readonly newMainHead?: string; readonly error?: string };
  /** Auto-close an original source PR after its bundle PR lands. */
  readonly closeOriginalPr: (pr: number, bundlePr: number) => boolean;
}

export interface SmartMergeV2RunResult {
  readonly mainBefore: string;
  readonly mainAfter: string;
  readonly carriedPrs: readonly number[];
  readonly dedupedPrs: readonly number[];
  readonly resolutions: readonly ConflictResolutionOutcome[];
  readonly parkedPrs: readonly number[];
  readonly securitySoloPrs: readonly number[];
  readonly serialTrainPrs: readonly number[];
  readonly bundles: readonly BundlePrRecord[];
  readonly closedSourcePrs: readonly number[];
  readonly structuralRepairCells: readonly StructuralRepairCell[];
  readonly metrics: SmartMergeV2Metrics;
  readonly events: readonly SmartMergeV2Event[];
  readonly state: SmartMergeV2PersistedState;
}

// ── Classification & Trailer helpers ────────────────────────────────────────────────────────────────────────────────

export function classifyConflict(files: readonly string[], policy: SmartMergeV2Policy): ConflictKind {
  if (files.length > 0 && files.every((f) => policy.lockfilePaths.some((p) => matchPattern(f, p)))) return 'lockfile';
  if (files.length > 0 && files.every((f) => policy.generatedPatterns.some((p) => matchPattern(f, p)))) return 'generated';
  if (files.length > 0 && files.every((f) => policy.appendPatterns.some((p) => matchPattern(f, p)))) return 'append';
  return 'semantic';
}

export function buildBundleTrailers(deltas: readonly { readonly pr: number; readonly patchId: string; readonly cell?: string | null }[]): string[] {
  const lines: string[] = [];
  for (const d of deltas) {
    lines.push(`Source-PR: #${d.pr}`);
    lines.push(`Source-Patch-Id: ${d.patchId}`);
    if (d.cell) lines.push(`Source-Cell: ${d.cell}`);
  }
  return lines;
}

export function isSecurity4Delta(delta: Pick<SmartMergeV2Delta, 'files' | 'security4'>): boolean {
  return delta.security4 === true || security4Hits(delta.files).length > 0;
}

// ── State Persistence ───────────────────────────────────────────────────────────────────────────────────────────────

function emptyState(): SmartMergeV2PersistedState {
  return { schema: 1, receiptsByPatchId: {}, landedPrs: [], closedPrs: [], landedBundleByPr: {}, parkedPrs: {}, hotspotHitCounts: {}, bundles: [] };
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

function isIntArray(raw: unknown): raw is number[] {
  return Array.isArray(raw) && raw.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0);
}

const VALID_CONFLICT_KINDS = new Set<string>(['generated', 'lockfile', 'append', 'semantic']);

function isValidPersistedState(raw: unknown): raw is SmartMergeV2PersistedState {
  if (!isPlainRecord(raw)) return false;
  if (raw.schema !== 1) return false;
  if (
    !isPlainRecord(raw.receiptsByPatchId) ||
    !isIntArray(raw.landedPrs) ||
    !isIntArray(raw.closedPrs) ||
    !isPlainRecord(raw.landedBundleByPr) ||
    !isPlainRecord(raw.parkedPrs) ||
    !isPlainRecord(raw.hotspotHitCounts) ||
    !Array.isArray(raw.bundles)
  ) {
    return false;
  }
  for (const [k, v] of Object.entries(raw.receiptsByPatchId)) {
    if (!SHA40.test(k) || !isPlainRecord(v)) return false;
    if (
      typeof v.patchId !== 'string' ||
      v.patchId !== k ||
      typeof v.receiptId !== 'string' ||
      (v.judged !== 'pass' && v.judged !== 'fail') ||
      typeof v.sourcePr !== 'number' ||
      !Number.isInteger(v.sourcePr) ||
      typeof v.recordedAt !== 'string'
    ) {
      return false;
    }
  }
  for (const [k, v] of Object.entries(raw.landedBundleByPr)) {
    if (!/^\d+$/u.test(k) || typeof v !== 'number' || !Number.isInteger(v) || v <= 0) return false;
  }
  for (const [, v] of Object.entries(raw.parkedPrs)) {
    if (!isPlainRecord(v)) return false;
    if (
      typeof v.pr !== 'number' ||
      !Number.isInteger(v.pr) ||
      typeof v.head !== 'string' ||
      typeof v.kind !== 'string' ||
      !VALID_CONFLICT_KINDS.has(v.kind) ||
      typeof v.rejudgeRequired !== 'boolean' ||
      typeof v.reason !== 'string'
    ) {
      return false;
    }
  }
  for (const [, v] of Object.entries(raw.hotspotHitCounts)) {
    if (!isIntArray(v)) return false;
  }
  for (const b of raw.bundles) {
    if (!isPlainRecord(b)) return false;
    if (
      typeof b.bundlePr !== 'number' ||
      !Number.isInteger(b.bundlePr) ||
      b.bundlePr < 0 ||
      typeof b.candidateBranch !== 'string' ||
      typeof b.baseMain !== 'string' ||
      !isIntArray(b.sourcePrs) ||
      !Array.isArray(b.trailers) ||
      b.trailers.some((t) => typeof t !== 'string') ||
      (b.gateVerdict !== 'pass' && b.gateVerdict !== 'fail') ||
      (b.judgeVerdict !== 'pass' && b.judgeVerdict !== 'fail') ||
      typeof b.written !== 'boolean' ||
      typeof b.landed !== 'boolean' ||
      !isIntArray(b.closedSourcePrs) ||
      (b.candidateHead !== undefined && typeof b.candidateHead !== 'string') ||
      (b.error !== undefined && typeof b.error !== 'string')
    ) {
      return false;
    }
  }
  return true;
}

export function loadSmartMergeV2State(statePath?: string): SmartMergeV2PersistedState {
  if (!statePath || !existsSync(statePath)) return emptyState();
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(statePath, 'utf8'));
  } catch (err) {
    // Fail-closed on corrupted ledger JSON: silently returning emptyState() would re-land already-landed PRs.
    throw new Error(`smart-merge v2: corrupted ledger at ${statePath} (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isValidPersistedState(parsed)) {
    throw new Error(`smart-merge v2: invalid ledger schema at ${statePath}`);
  }
  return {
    schema: 1,
    receiptsByPatchId: { ...parsed.receiptsByPatchId },
    landedPrs: [...parsed.landedPrs],
    closedPrs: [...parsed.closedPrs],
    landedBundleByPr: { ...parsed.landedBundleByPr },
    parkedPrs: { ...parsed.parkedPrs },
    hotspotHitCounts: { ...parsed.hotspotHitCounts },
    bundles: [...parsed.bundles],
  };
}

function saveSmartMergeV2State(statePath: string | undefined, state: SmartMergeV2PersistedState): void {
  if (!statePath) return;
  const dir = dirname(statePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.smart-merge-v2-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  const payload = JSON.stringify(state, null, 2);
  let fd: number | null = null;
  try {
    fd = openSync(tmpPath, 'w', 0o644);
    writeFileSync(fd, payload);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, statePath);
    const dirFd = openSync(dir, 'r');
    try {
      fsyncSync(dirFd);
    } finally {
      closeSync(dirFd);
    }
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      /* ignore cleanup error */
    }
    throw err;
  }
}

// ── Delta Patch-Id Resolution ───────────────────────────────────────────────────────────────────────────────────────

function resolveStableDeltaPatchId(delta: SmartMergeV2Delta, ports: Pick<SmartMergeV2Ports, 'git' | 'computePatchId'>): string {
  if (delta.patchId !== undefined) {
    const clean = delta.patchId.trim().toLowerCase();
    if (!SHA40.test(clean)) {
      throw new Error(`smart-merge v2: PR #${delta.pr} patchId must be a 40-hex git stable patch-id (got ${JSON.stringify(delta.patchId)})`);
    }
    return clean;
  }
  if (delta.diffText !== undefined) {
    const resolved = ports.computePatchId
      ? ports.computePatchId(delta.diffText)?.toLowerCase() ?? null
      : stablePatchId(ports.git ?? gitAt(tmpdir()), delta.diffText);
    if (!resolved || !SHA40.test(resolved)) {
      throw new Error(`smart-merge v2: PR #${delta.pr} diffText produced no git stable patch-id`);
    }
    return resolved;
  }
  throw new Error(`smart-merge v2: PR #${delta.pr} requires explicit git stable patchId or diffText`);
}

// ── Main Orchestrator ───────────────────────────────────────────────────────────────────────────────────────────────

export function runSmartMergeV2(
  deltasInput: readonly SmartMergeV2Delta[],
  ports: SmartMergeV2Ports,
  opts: {
    readonly policy?: SmartMergeV2Policy;
    readonly statePath?: string;
    readonly initialState?: SmartMergeV2PersistedState;
    readonly candidateBranch?: string;
  } = {},
): SmartMergeV2RunResult {
  const policy = opts.policy ?? loadSmartMergeV2Policy();
  const now = ports.now ?? (() => new Date());
  const at = (): string => now().toISOString();
  const candidateBranch = opts.candidateBranch ?? 'smart-merge-v2/candidate';

  const persisted = opts.initialState
    ? {
        schema: 1 as const,
        receiptsByPatchId: { ...opts.initialState.receiptsByPatchId },
        landedPrs: [...opts.initialState.landedPrs],
        closedPrs: [...opts.initialState.closedPrs],
        landedBundleByPr: { ...(opts.initialState.landedBundleByPr ?? {}) },
        parkedPrs: { ...opts.initialState.parkedPrs },
        hotspotHitCounts: Object.fromEntries(Object.entries(opts.initialState.hotspotHitCounts).map(([k, v]) => [k, [...v]])),
        bundles: [...opts.initialState.bundles],
      }
    : loadSmartMergeV2State(opts.statePath);

  const landedSet = new Set<number>(persisted.landedPrs);
  const closedSet = new Set<number>(persisted.closedPrs);
  const events: SmartMergeV2Event[] = [];
  const emit = (kind: SmartMergeV2Event['kind'], detail: string, pr?: number, data?: Record<string, unknown>): void => {
    events.push({ at: at(), kind, ...(pr !== undefined ? { pr } : {}), detail, ...(data ? { data } : {}) });
  };

  const snapshotState = (): SmartMergeV2PersistedState => ({
    schema: 1,
    receiptsByPatchId: persisted.receiptsByPatchId,
    landedPrs: [...landedSet].sort((a, b) => a - b),
    closedPrs: [...closedSet].sort((a, b) => a - b),
    landedBundleByPr: persisted.landedBundleByPr,
    parkedPrs: persisted.parkedPrs,
    hotspotHitCounts: persisted.hotspotHitCounts,
    bundles: persisted.bundles,
  });
  const persistNow = (): void => {
    saveSmartMergeV2State(opts.statePath, snapshotState());
  };

  const mainBefore = ports.currentMainHead();
  let candidateBaseMain = mainBefore;

  const carriedPrs: number[] = [];
  const dedupedPrs: number[] = [];
  const resolutions: ConflictResolutionOutcome[] = [];
  const parkedPrs: number[] = [];
  const securitySoloPrs: number[] = [];
  const serialTrainPrs: number[] = [];
  const bundles: BundlePrRecord[] = [];
  const closedSourcePrs: number[] = [];
  const structuralRepairCells: StructuralRepairCell[] = [];

  let conflictsTotal = 0;
  let conflictsAutoResolved = 0;
  let carryEligible = 0;
  let carryHits = 0;
  let restacks = 0;
  let gatesRun = 0;
  let judgmentsRun = 0;

  // Step 0a: Reconcile persisted ledger against remote state on startup/restart (mandatory & fail-closed)
  const closedBundleSet = new Set<number>();
  {
    let rec: ReturnType<SmartMergeV2Ports['reconcileRemoteState']>;
    try {
      rec = ports.reconcileRemoteState({
        bundles: persisted.bundles,
        prs: deltasInput.map((d) => d.pr),
      });
    } catch (err) {
      throw new Error(`smart-merge v2: remote reconciliation threw (${err instanceof Error ? err.message : String(err)})`);
    }
    if (rec.ok !== true) {
      throw new Error(`smart-merge v2: remote reconciliation failed (${rec.error ?? 'ok !== true'})`);
    }
    let changed = false;
    for (const openB of rec.openBundles ?? []) {
      if (openB.bundlePr <= 0) continue;
      const existingIdx = persisted.bundles.findIndex((b) => b.bundlePr === openB.bundlePr);
      if (existingIdx < 0) {
        persisted.bundles.push({ ...openB, written: true });
        changed = true;
      } else {
        const prev = persisted.bundles[existingIdx]!;
        if (
          !prev.landed &&
          (prev.candidateHead !== openB.candidateHead ||
            prev.baseMain !== openB.baseMain ||
            prev.candidateBranch !== openB.candidateBranch)
        ) {
          persisted.bundles[existingIdx] = {
            ...prev,
            candidateBranch: openB.candidateBranch,
            candidateHead: openB.candidateHead,
            baseMain: openB.baseMain,
            sourcePrs: openB.sourcePrs,
            written: true,
          };
          changed = true;
        }
      }
    }
    for (const closedBundlePr of rec.closedBundles ?? []) {
      closedBundleSet.add(closedBundlePr);
    }
    for (const bundlePr of rec.landedBundles ?? []) {
      const idx = persisted.bundles.findIndex((b) => b.bundlePr === bundlePr);
      if (idx >= 0) {
        const b = persisted.bundles[idx]!;
        if (!b.landed) {
          persisted.bundles[idx] = { ...b, landed: true };
          changed = true;
        }
        for (const src of b.sourcePrs) {
          if (!landedSet.has(src)) {
            landedSet.add(src);
            persisted.landedBundleByPr[String(src)] = bundlePr;
            changed = true;
          }
        }
      }
    }
    for (const pr of rec.landedPrs ?? []) {
      if (!landedSet.has(pr)) {
        landedSet.add(pr);
        changed = true;
      }
    }
    for (const pr of rec.closedPrs ?? []) {
      if (!closedSet.has(pr)) {
        closedSet.add(pr);
        changed = true;
      }
    }
    if (changed) {
      persistNow();
      emit('remote-reconciled', `reconciled remote state (${landedSet.size} landed, ${closedSet.size} closed)`);
    }
  }

  // Step 0b: Retry closing any previously landed original PRs that stayed open before a crash or close failure
  const closeBundledSourcePr = (src: number, bundlePr: number): boolean => {
    try {
      if (!ports.closeOriginalPr(src, bundlePr)) {
        emit('source-pr-close-failed', `original PR #${src} close returned false after bundle #${bundlePr}`, src, { bundlePr });
        return false;
      }
    } catch (err) {
      emit('source-pr-close-failed', `original PR #${src} close threw (${err instanceof Error ? err.message : String(err)})`, src, { bundlePr });
      return false;
    }
    closedSet.add(src);
    if (!closedSourcePrs.includes(src)) closedSourcePrs.push(src);
    const bIdx = persisted.bundles.findIndex((b) => b.bundlePr === bundlePr);
    if (bIdx >= 0) {
      const prev = persisted.bundles[bIdx]!;
      if (!prev.closedSourcePrs.includes(src)) {
        persisted.bundles[bIdx] = { ...prev, closedSourcePrs: [...prev.closedSourcePrs, src] };
      }
    }
    persistNow();
    emit('source-pr-closed', `original PR #${src} auto-closed after bundle #${bundlePr} landed`, src, { bundlePr });
    return true;
  };

  for (const pr of [...landedSet].sort((a, b) => a - b)) {
    if (closedSet.has(pr)) continue;
    const bundlePr = persisted.landedBundleByPr[String(pr)]
      ?? persisted.bundles.find((b) => b.landed && b.sourcePrs.includes(pr))?.bundlePr;
    if (bundlePr !== undefined) {
      closeBundledSourcePr(pr, bundlePr);
    }
  }

  // Step 1: Delta identity (git stable patch-id) deduplication + receipt/judgment carry + restart idempotency
  interface WorkingDelta {
    readonly pr: number;
    head: string;
    readonly cell: string | null;
    readonly files: readonly string[];
    patchId: string;
    judged: 'pass' | 'pending' | 'fail';
    receiptId: string | null;
    readonly conflictFiles: readonly string[];
    readonly security4: boolean;
    needsRejudge: boolean;
  }

  const seenPatchIds = new Map<string, number>();
  const active: WorkingDelta[] = [];

  // Resolve patch-ids and scan for ANY current `judged: 'fail'` BEFORE deduplication so order never masks failure.
  const resolvedInputs: Array<{ readonly d: SmartMergeV2Delta; readonly patchId: string }> = [];
  for (const d of deltasInput) {
    if (landedSet.has(d.pr) || closedSet.has(d.pr)) {
      emit('restart-skipped-landed', `PR #${d.pr} already landed/closed in persisted ledger`, d.pr);
      continue;
    }
    resolvedInputs.push({ d, patchId: resolveStableDeltaPatchId(d, ports) });
  }

  const poisonedPatchIds = new Set<string>();
  for (const { d, patchId } of resolvedInputs) {
    if (d.judged === 'fail') {
      poisonedPatchIds.add(patchId);
      const prev = persisted.receiptsByPatchId[patchId];
      persisted.receiptsByPatchId[patchId] = {
        patchId,
        receiptId: d.receiptId ?? prev?.receiptId ?? `fail-${d.pr}`,
        judged: 'fail',
        sourcePr: d.pr,
        recordedAt: at(),
      };
      persistNow();
      emit('receipt-carry-rejected', `PR #${d.pr} current judged=fail overrides stored pass receipt on patch-id ${patchId.slice(0, 12)}`, d.pr, { patchId });
    }
  }

  for (const { d, patchId } of resolvedInputs) {
    if (poisonedPatchIds.has(patchId)) {
      if (d.judged !== 'fail') {
        emit(
          'receipt-carry-rejected',
          `PR #${d.pr} shares patch-id ${patchId.slice(0, 12)} with a failing delta -> blocked from landing`,
          d.pr,
          { patchId },
        );
      }
      continue;
    }
    const existingOwner = seenPatchIds.get(patchId);
    if (existingOwner !== undefined) {
      dedupedPrs.push(d.pr);
      emit('duplicate-patch-id', `PR #${d.pr} shares patch-id ${patchId.slice(0, 12)} with #${existingOwner} -> deduped`, d.pr, { patchId, ownerPr: existingOwner });
      continue;
    }
    seenPatchIds.set(patchId, d.pr);

    // Explicit receipt carry contract: carry prior `'pass'` receipt only when no failing sibling invalidated patch-id.
    carryEligible++;
    const stored = persisted.receiptsByPatchId[patchId];
    let judged = d.judged;
    let receiptId = d.receiptId ?? null;
    if (d.judged === 'pending' && stored?.judged === 'pass') {
      carryHits++;
      carriedPrs.push(d.pr);
      judged = 'pass';
      receiptId = stored.receiptId;
      emit('receipt-carried', `PR #${d.pr} carried receipt ${stored.receiptId} by patch-id ${patchId.slice(0, 12)}`, d.pr, { patchId, receiptId: stored.receiptId });
    } else if (d.judged === 'pass' && stored?.judged === 'pass') {
      carryHits++;
      carriedPrs.push(d.pr);
      receiptId = receiptId ?? stored.receiptId;
      emit('receipt-carried', `PR #${d.pr} carried receipt ${receiptId} by patch-id ${patchId.slice(0, 12)}`, d.pr, { patchId, receiptId });
    } else if (d.judged === 'pass' && d.receiptId) {
      // Register valid passing receipt so subsequent main moves / restarts carry it by patch-id.
      persisted.receiptsByPatchId[patchId] = { patchId, receiptId: d.receiptId, judged: 'pass', sourcePr: d.pr, recordedAt: at() };
      persistNow();
      carryHits++;
      carriedPrs.push(d.pr);
      emit('receipt-carried', `PR #${d.pr} registered receipt ${d.receiptId} on patch-id ${patchId.slice(0, 12)}`, d.pr, { patchId, receiptId: d.receiptId });
    }

    active.push({
      pr: d.pr,
      head: d.head,
      cell: d.cell ?? null,
      files: [...new Set(d.files)].sort(),
      patchId,
      judged,
      receiptId,
      conflictFiles: [...(d.conflictFiles ?? [])],
      security4: isSecurity4Delta(d),
      needsRejudge: false,
    });
  }

  // Helper: speculative candidate restack whenever main moves concurrently
  const ensureCandidateCurrent = (
    branch: string,
    deltas: readonly { readonly pr: number; readonly head: string; readonly patchId: string }[],
    trailers: readonly string[],
    currentHead: string,
  ): { readonly ok: true; readonly candidateHead: string; readonly restacked: boolean } | { readonly ok: false; readonly reason: string } => {
    const liveMain = ports.currentMainHead();
    if (liveMain === candidateBaseMain) {
      return { ok: true, candidateHead: currentHead, restacked: false };
    }
    const prs = deltas.map((d) => d.pr);
    let lastError = 'restack failed';
    for (let attempt = 0; attempt < policy.maxRestackRetries; attempt++) {
      const targetMain = ports.currentMainHead();
      const rs = ports.restackCandidate({
        branch,
        fromMain: candidateBaseMain,
        toMain: targetMain,
        prs,
        deltas,
        trailers,
      });
      restacks++;
      emit('candidate-restacked', `main moved ${candidateBaseMain.slice(0, 12)} -> ${targetMain.slice(0, 12)}; restacked candidate only (deltas=${prs.length}, receipts preserved)`, undefined, {
        fromMain: candidateBaseMain,
        toMain: targetMain,
        prs,
        ok: rs.ok,
      });
      if (!rs.ok) {
        lastError = rs.reason ?? 'restackCandidate returned ok=false';
        emit('candidate-restack-failed', `candidate restack failed (${lastError})`, undefined, { targetMain, prs, reason: lastError });
        return { ok: false, reason: lastError };
      }
      if (!rs.candidateHead.trim()) {
        lastError = 'restackCandidate returned empty candidateHead';
        emit('candidate-restack-failed', lastError, undefined, { targetMain, prs });
        return { ok: false, reason: lastError };
      }
      candidateBaseMain = targetMain;
      if (ports.currentMainHead() === candidateBaseMain) {
        return { ok: true, candidateHead: rs.candidateHead, restacked: true };
      }
      lastError = 'main advanced again during restack verification';
    }
    emit('candidate-restack-failed', lastError, undefined, { prs });
    return { ok: false, reason: lastError };
  };

  // Shared gate + judgment + concurrent-main re-verification loop
  const verifyCandidateCurrent = (
    lane: 'bundle' | 'serial' | 'security4',
    branch: string,
    deltas: readonly { readonly pr: number; readonly head: string; readonly patchId: string }[],
    trailers: readonly string[],
    initialCandidateHead: string,
  ): {
    readonly ok: true;
    readonly candidateHead: string;
    readonly baseMain: string;
    readonly gateVerdict: 'pass';
    readonly judgeVerdict: 'pass';
  } | {
    readonly ok: false;
    readonly candidateHead: string;
    readonly baseMain: string;
    readonly gateVerdict: 'pass' | 'fail';
    readonly judgeVerdict: 'pass' | 'fail';
    readonly error: string;
  } => {
    const prs = deltas.map((d) => d.pr);
    let candidateHead = initialCandidateHead;
    for (let round = 0; round <= policy.maxRestackRetries; round++) {
      const curPre = ensureCandidateCurrent(branch, deltas, trailers, candidateHead);
      if (!curPre.ok) {
        return { ok: false, candidateHead, baseMain: candidateBaseMain, gateVerdict: 'fail', judgeVerdict: 'fail', error: curPre.reason };
      }
      candidateHead = curPre.candidateHead;

      const gateVerdict = ports.gateCandidate({ candidateHead, prs, lane });
      gatesRun++;
      if (gateVerdict !== 'pass') {
        return { ok: false, candidateHead, baseMain: candidateBaseMain, gateVerdict: 'fail', judgeVerdict: 'fail', error: `${lane} gate failed` };
      }
      const judgeVerdict = ports.judgeCandidate({ candidateHead, prs, lane });
      judgmentsRun++;
      if (judgeVerdict !== 'pass') {
        return { ok: false, candidateHead, baseMain: candidateBaseMain, gateVerdict: 'pass', judgeVerdict: 'fail', error: `${lane} judgment failed` };
      }

      const curPost = ensureCandidateCurrent(branch, deltas, trailers, candidateHead);
      if (!curPost.ok) {
        return { ok: false, candidateHead, baseMain: candidateBaseMain, gateVerdict: 'pass', judgeVerdict: 'pass', error: curPost.reason };
      }
      if (!curPost.restacked) {
        return { ok: true, candidateHead, baseMain: candidateBaseMain, gateVerdict: 'pass', judgeVerdict: 'pass' };
      }
      // Main moved after gate/judgment -> candidate was restacked to a new head, so re-gate & re-judge before landing!
      candidateHead = curPost.candidateHead;
    }
    return {
      ok: false,
      candidateHead,
      baseMain: candidateBaseMain,
      gateVerdict: 'fail',
      judgeVerdict: 'fail',
      error: 'restack retry budget exceeded during candidate verification',
    };
  };

  // Step 2: Classify & resolve conflicts per recipe (4 kinds: generated · lockfile · append · semantic)
  const readyAfterConflicts: WorkingDelta[] = [];
  for (const d of active) {
    if (!d.conflictFiles.length) {
      readyAfterConflicts.push(d);
      continue;
    }
    conflictsTotal++;
    const kind = classifyConflict(d.conflictFiles, policy);
    const r = ports.resolveConflict({
      delta: { pr: d.pr, head: d.head, cell: d.cell, files: d.files, patchId: d.patchId, judged: d.judged, receiptId: d.receiptId, conflictFiles: d.conflictFiles, security4: d.security4 },
      kind,
      files: d.conflictFiles,
    });
    if (!r.ok) {
      parkedPrs.push(d.pr);
      persisted.parkedPrs[String(d.pr)] = { pr: d.pr, head: d.head, kind, rejudgeRequired: true, reason: r.reason };
      persistNow();
      resolutions.push({ pr: d.pr, kind, files: d.conflictFiles, resolved: false, rejudgeRequired: true, reason: r.reason });
      emit('conflict-parked', `PR #${d.pr} ${kind} conflict resolution failed -> parked + rejudgeRequired (${r.reason})`, d.pr, { kind, files: d.conflictFiles, reason: r.reason });
      continue;
    }
    conflictsAutoResolved++;
    const preRepairHead = d.head;
    if (r.newHead) d.head = r.newHead;
    const headChanged = d.head !== preRepairHead;

    // Bind repaired delta to verified post-repair patch-id whenever head changed (semantic OR generated/lockfile/append).
    let postRepairPatchId: string | null = null;
    if (r.resolvedPatchId && SHA40.test(r.resolvedPatchId.trim().toLowerCase())) {
      postRepairPatchId = r.resolvedPatchId.trim().toLowerCase();
    } else if (r.resolvedDiffText) {
      const computed = ports.computePatchId
        ? ports.computePatchId(r.resolvedDiffText)?.toLowerCase() ?? null
        : stablePatchId(ports.git ?? gitAt(tmpdir()), r.resolvedDiffText);
      if (computed && SHA40.test(computed)) postRepairPatchId = computed;
    } else if (!headChanged) {
      postRepairPatchId = d.patchId;
    }

    if (kind === 'semantic' || headChanged) {
      // Guard: semantic conflict repairs and any head-changing repair MUST re-judge on the new head + patch-id!
      d.needsRejudge = true;
      const verdict = ports.rejudge({ pr: d.pr, head: d.head, cell: d.cell, files: d.files, patchId: postRepairPatchId ?? d.patchId, judged: d.judged, receiptId: d.receiptId, security4: d.security4 }, d.head);
      judgmentsRun++;
      d.judged = verdict;
      d.needsRejudge = verdict !== 'pass';
      if (kind === 'semantic') emit('semantic-rejudged', `PR #${d.pr} semantic repair re-judged -> ${verdict}`, d.pr, { verdict, newHead: d.head });
      else emit('conflict-resolved', `PR #${d.pr} ${kind} conflict auto-resolved & re-judged -> ${verdict}`, d.pr, { kind, verdict, newHead: d.head, files: d.conflictFiles });
      if (verdict !== 'pass') {
        resolutions.push({ pr: d.pr, kind, files: d.conflictFiles, resolved: true, rejudgeRequired: true, rejudgeVerdict: verdict, ...(r.newHead ? { newHead: r.newHead } : {}), reason: r.reason });
        parkedPrs.push(d.pr);
        persisted.parkedPrs[String(d.pr)] = { pr: d.pr, head: d.head, kind, rejudgeRequired: true, reason: `${kind} repair rejudge failed` };
        if (postRepairPatchId) {
          persisted.receiptsByPatchId[postRepairPatchId] = {
            patchId: postRepairPatchId,
            receiptId: d.receiptId ?? `rejudge-failed-${d.pr}`,
            judged: 'fail',
            sourcePr: d.pr,
            recordedAt: at(),
          };
        }
        persisted.receiptsByPatchId[d.patchId] = {
          patchId: d.patchId,
          receiptId: d.receiptId ?? `rejudge-failed-${d.pr}`,
          judged: 'fail',
          sourcePr: d.pr,
          recordedAt: at(),
        };
        persistNow();
        emit('receipt-carry-rejected', `PR #${d.pr} ${kind} rejudge failed -> invalidated pass receipt on ${(postRepairPatchId ?? d.patchId).slice(0, 12)}`, d.pr, { patchId: postRepairPatchId ?? d.patchId });
        emit('conflict-parked', `PR #${d.pr} ${kind} repair failed re-judgment -> parked`, d.pr, { kind });
        continue;
      }
      if (!postRepairPatchId) {
        parkedPrs.push(d.pr);
        d.needsRejudge = true;
        persisted.parkedPrs[String(d.pr)] = {
          pr: d.pr,
          head: d.head,
          kind,
          rejudgeRequired: true,
          reason: `${kind} repair changed head without verifiable post-repair patchId`,
        };
        persistNow();
        resolutions.push({ pr: d.pr, kind, files: d.conflictFiles, resolved: false, rejudgeRequired: true, rejudgeVerdict: verdict, ...(r.newHead ? { newHead: r.newHead } : {}), reason: 'missing post-repair patchId' });
        emit('conflict-parked', `PR #${d.pr} ${kind} repair missing post-repair patchId -> parked`, d.pr, { kind, files: d.conflictFiles });
        continue;
      }
      resolutions.push({ pr: d.pr, kind, files: d.conflictFiles, resolved: true, rejudgeRequired: true, rejudgeVerdict: verdict, ...(r.newHead ? { newHead: r.newHead } : {}), reason: r.reason });
      d.patchId = postRepairPatchId;
      persisted.receiptsByPatchId[postRepairPatchId] = {
        patchId: postRepairPatchId,
        receiptId: d.receiptId ?? `rejudged-${d.pr}`,
        judged: 'pass',
        sourcePr: d.pr,
        recordedAt: at(),
      };
      persistNow();
      readyAfterConflicts.push(d);
    } else {
      resolutions.push({ pr: d.pr, kind, files: d.conflictFiles, resolved: true, rejudgeRequired: false, ...(r.newHead ? { newHead: r.newHead } : {}), reason: r.reason });
      emit('conflict-resolved', `PR #${d.pr} ${kind} conflict auto-resolved (${r.reason})`, d.pr, { kind, files: d.conflictFiles });
      readyAfterConflicts.push(d);
    }
  }

  // Step 3: Partition into (a) security-4 solo (NEVER bundled), (b) hotspot serial train, (c) disjoint bundle candidates
  const fileOwners = new Map<string, number[]>();
  for (const d of readyAfterConflicts) {
    for (const f of d.files) {
      const list = fileOwners.get(f) ?? [];
      list.push(d.pr);
      fileOwners.set(f, list);
    }
  }

  const hotspotFiles = new Set<string>();
  for (const [file, prs] of fileOwners) {
    if (prs.length >= policy.hotspotOverlapMin) {
      hotspotFiles.add(file);
      const prev = new Set(persisted.hotspotHitCounts[file] ?? []);
      for (const p of prs) prev.add(p);
      const allHits = [...prev].sort((a, b) => a - b);
      persisted.hotspotHitCounts[file] = allHits;
      if (allHits.length >= policy.structuralRepairMinHits) {
        const slug = file.replace(/[^a-zA-Z0-9]+/gu, '-').replace(/^-|-$/gu, '').toUpperCase().slice(0, 32);
        const cell: StructuralRepairCell = {
          file,
          hittingPrs: allHits,
          suggestedCellId: `STRUCTURAL-SPLIT-${slug}`,
          reason: `hotspot ${file} touched by ${allHits.length} PRs (${allHits.map((n) => `#${n}`).join(',')}) >= ${policy.structuralRepairMinHits}`,
        };
        structuralRepairCells.push(cell);
        emit('structural-repair-proposed', cell.reason, undefined, { file, suggestedCellId: cell.suggestedCellId, hittingPrs: allHits });
      }
    }
  }
  if (hotspotFiles.size > 0) persistNow();

  const securityLane: WorkingDelta[] = [];
  const serialLane: WorkingDelta[] = [];
  const bundleEligible: WorkingDelta[] = [];

  for (const d of readyAfterConflicts) {
    if (d.security4) {
      securityLane.push(d);
      securitySoloPrs.push(d.pr);
      emit('security4-isolated', `PR #${d.pr} touches security-4 path -> isolated from bundle PR`, d.pr, { files: d.files });
      continue;
    }
    if (d.judged !== 'pass' || d.needsRejudge) {
      // Guard: non-passing / un-rejudged deltas never enter the bundle PR.
      continue;
    }
    if (d.files.some((f) => hotspotFiles.has(f))) {
      serialLane.push(d);
      serialTrainPrs.push(d.pr);
      continue;
    }
    bundleEligible.push(d);
  }

  // Step 4: Assemble speculative candidate, verify on real candidateHead, write & land disjoint bundle PRs
  const usedBundleFiles = new Set<string>();
  const batchGroups: WorkingDelta[][] = [];
  let curGroup: WorkingDelta[] = [];
  for (const d of bundleEligible) {
    const overlapsBatch = d.files.some((f) => usedBundleFiles.has(f));
    if (overlapsBatch) {
      serialLane.push(d);
      serialTrainPrs.push(d.pr);
      continue;
    }
    curGroup.push(d);
    for (const f of d.files) usedBundleFiles.add(f);
    if (curGroup.length >= policy.maxBundleDeltas) {
      batchGroups.push(curGroup);
      curGroup = [];
      usedBundleFiles.clear();
    }
  }
  if (curGroup.length) batchGroups.push(curGroup);

  for (const group of batchGroups) {
    const sourcePrs = group.map((d) => d.pr);
    const trailers = buildBundleTrailers(group);
    const deltaRefs = group.map((d) => ({ pr: d.pr, head: d.head, patchId: d.patchId }));

    const samePrSet = (a: readonly number[], b: readonly number[]): boolean => {
      if (a.length !== b.length) return false;
      const sa = [...a].sort((x, y) => x - y);
      const sb = [...b].sort((x, y) => x - y);
      return sa.every((v, i) => v === sb[i]);
    };
    const overlappingOpen = persisted.bundles.filter(
      (b) =>
        b.written &&
        !b.landed &&
        b.bundlePr > 0 &&
        !closedBundleSet.has(b.bundlePr) &&
        !samePrSet(b.sourcePrs, sourcePrs) &&
        b.sourcePrs.some((p) => sourcePrs.includes(p)),
    );
    if (overlappingOpen.length > 0) {
      const conflictBundle = overlappingOpen[0]!;
      const err = `sourcePrs [${sourcePrs.join(',')}] partially overlap open unlanded bundle PR #${conflictBundle.bundlePr} [${conflictBundle.sourcePrs.join(',')}]`;
      const errRec: BundlePrRecord = {
        bundlePr: conflictBundle.bundlePr,
        candidateBranch: conflictBundle.candidateBranch,
        baseMain: candidateBaseMain,
        sourcePrs,
        trailers,
        gateVerdict: 'fail',
        judgeVerdict: 'fail',
        written: false,
        landed: false,
        closedSourcePrs: [],
        error: err,
      };
      bundles.push(errRec);
      emit('bundle-write-failed', `refused overlapping bundle (${err}) -> original PRs left OPEN`, conflictBundle.bundlePr, {
        sourcePrs,
        overlappingBundlePr: conflictBundle.bundlePr,
        error: err,
      });
      continue;
    }
    const existingWrittenIdx = persisted.bundles.findIndex(
      (b) => b.written && !b.landed && b.bundlePr > 0 && !closedBundleSet.has(b.bundlePr) && samePrSet(b.sourcePrs, sourcePrs),
    );
    const existingWritten = existingWrittenIdx >= 0 ? persisted.bundles[existingWrittenIdx]! : null;
    // Distinct branch per bundle avoids overwriting an earlier open/failed bundle's candidate head.
    const bundleBranch = existingWritten?.candidateBranch ?? `${candidateBranch}/bundle-${sourcePrs.join('-')}`;

    const asm = ports.assembleCandidate({ branch: bundleBranch, baseMain: candidateBaseMain, deltas: deltaRefs, trailers });
    if (!asm.ok || !asm.candidateHead.trim()) {
      const err = !asm.ok ? asm.reason : 'assembleCandidate returned empty candidateHead';
      const rec: BundlePrRecord = {
        bundlePr: existingWritten?.bundlePr ?? 0,
        candidateBranch: bundleBranch,
        baseMain: candidateBaseMain,
        sourcePrs,
        trailers,
        gateVerdict: 'fail',
        judgeVerdict: 'fail',
        written: Boolean(existingWritten),
        landed: false,
        closedSourcePrs: [],
        error: err,
      };
      bundles.push(rec);
      emit('bundle-write-failed', `bundle assembly failed (${err}) -> original PRs left OPEN`, existingWritten?.bundlePr, { sourcePrs, error: err });
      continue;
    }
    emit('candidate-assembled', `assembled candidate ${asm.candidateHead.slice(0, 12)} on ${bundleBranch} (${sourcePrs.length} deltas)`, undefined, {
      candidateHead: asm.candidateHead,
      sourcePrs,
    });

    const verified = verifyCandidateCurrent('bundle', bundleBranch, deltaRefs, trailers, asm.candidateHead);
    if (!verified.ok) {
      const rec: BundlePrRecord = {
        bundlePr: existingWritten?.bundlePr ?? 0,
        candidateBranch: bundleBranch,
        candidateHead: verified.candidateHead,
        baseMain: verified.baseMain,
        sourcePrs,
        trailers,
        gateVerdict: verified.gateVerdict,
        judgeVerdict: verified.judgeVerdict,
        written: Boolean(existingWritten),
        landed: false,
        closedSourcePrs: [],
        error: verified.error,
      };
      bundles.push(rec);
      continue;
    }

    let bundlePr: number;
    let persistedBundleIdx: number;
    let writtenRec: BundlePrRecord;

    if (existingWrittenIdx >= 0 && existingWritten) {
      bundlePr = existingWritten.bundlePr;
      if (ports.updateBundlePr) {
        const up = ports.updateBundlePr({
          bundlePr,
          branch: bundleBranch,
          candidateHead: verified.candidateHead,
          baseMain: verified.baseMain,
          sourcePrs,
          trailers,
        });
        if (!up.ok) {
          // Preserve confirmed remote candidateHead/baseMain on update failure rather than persisting an unpushed head.
          const errRec: BundlePrRecord = { ...existingWritten, error: up.error ?? 'updateBundlePr failed' };
          persisted.bundles[existingWrittenIdx] = errRec;
          persistNow();
          bundles.push(errRec);
          emit('bundle-write-failed', `bundle PR #${bundlePr} update failed (${errRec.error}) -> original PRs left OPEN`, bundlePr, { sourcePrs, error: errRec.error });
          continue;
        }
      } else if (existingWritten.candidateHead !== verified.candidateHead) {
        // Fail-closed: cannot land reused bundle if candidateHead changed without an updateBundlePr push port.
        const err = 'reused bundle candidateHead changed without updateBundlePr port';
        const errRec: BundlePrRecord = { ...existingWritten, error: err };
        persisted.bundles[existingWrittenIdx] = errRec;
        persistNow();
        bundles.push(errRec);
        emit('bundle-write-failed', `bundle PR #${bundlePr} refused stale remote head (${err}) -> original PRs left OPEN`, bundlePr, {
          sourcePrs,
          existingHead: existingWritten.candidateHead,
          verifiedHead: verified.candidateHead,
          error: err,
        });
        continue;
      }
      writtenRec = {
        ...existingWritten,
        candidateBranch: bundleBranch,
        candidateHead: verified.candidateHead,
        baseMain: verified.baseMain,
        trailers,
        gateVerdict: verified.gateVerdict,
        judgeVerdict: verified.judgeVerdict,
        written: true,
        landed: false,
        error: undefined,
      };
      persistedBundleIdx = existingWrittenIdx;
      persisted.bundles[persistedBundleIdx] = writtenRec;
      persistNow();
      emit('bundle-reused', `reused existing open bundle PR #${bundlePr} for [${sourcePrs.map((n) => `#${n}`).join(',')}] (0 duplicate PR created)`, bundlePr, {
        sourcePrs,
        candidateHead: verified.candidateHead,
      });
    } else {
      let writeRes: { readonly ok: true; readonly bundlePr: number } | { readonly ok: false; readonly error: string };
      try {
        writeRes = ports.writeBundlePr({
          branch: bundleBranch,
          candidateHead: verified.candidateHead,
          baseMain: verified.baseMain,
          sourcePrs,
          trailers,
        });
      } catch (err) {
        writeRes = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }

      if (!writeRes.ok) {
        // Failure path 3: PR write failure -> original PRs MUST NOT be closed!
        const rec: BundlePrRecord = {
          bundlePr: 0,
          candidateBranch: bundleBranch,
          candidateHead: verified.candidateHead,
          baseMain: verified.baseMain,
          sourcePrs,
          trailers,
          gateVerdict: verified.gateVerdict,
          judgeVerdict: verified.judgeVerdict,
          written: false,
          landed: false,
          closedSourcePrs: [],
          error: writeRes.error,
        };
        bundles.push(rec);
        emit('bundle-write-failed', `bundle PR write failed (${writeRes.error}) -> original PRs [${sourcePrs.join(',')}] left OPEN`, undefined, {
          sourcePrs,
          error: writeRes.error,
        });
        continue;
      }

      bundlePr = writeRes.bundlePr;
      // Persist written bundle PR before landing attempt (durable recovery across crash/restart).
      writtenRec = {
        bundlePr,
        candidateBranch: bundleBranch,
        candidateHead: verified.candidateHead,
        baseMain: verified.baseMain,
        sourcePrs,
        trailers,
        gateVerdict: verified.gateVerdict,
        judgeVerdict: verified.judgeVerdict,
        written: true,
        landed: false,
        closedSourcePrs: [],
      };
      persistedBundleIdx = persisted.bundles.push(writtenRec) - 1;
      persistNow();
      emit('bundle-created', `bundle PR #${bundlePr} created for [${sourcePrs.map((n) => `#${n}`).join(',')}] with ${trailers.length} trailer lines`, bundlePr, {
        sourcePrs,
        trailers,
        candidateHead: verified.candidateHead,
      });
    }

    const landRes = ports.landPr({
      pr: bundlePr,
      candidateHead: verified.candidateHead,
      lane: 'bundle',
      baseMain: verified.baseMain,
    });
    if (!landRes.ok) {
      const errRec: BundlePrRecord = { ...writtenRec, landed: false, error: landRes.error ?? 'bundle land failed' };
      persisted.bundles[persistedBundleIdx] = errRec;
      persistNow();
      bundles.push(errRec);
      emit('bundle-write-failed', `bundle PR #${bundlePr} land failed -> original PRs left OPEN`, bundlePr, { sourcePrs, error: errRec.error });
      continue;
    }

    if (landRes.newMainHead) candidateBaseMain = landRes.newMainHead;
    // Record landing durability immediately BEFORE closing any original PR!
    persisted.bundles[persistedBundleIdx] = { ...writtenRec, baseMain: candidateBaseMain, landed: true };
    for (const src of sourcePrs) {
      landedSet.add(src);
      persisted.landedBundleByPr[String(src)] = bundlePr;
    }
    persistNow();
    emit('bundle-landed', `bundle PR #${bundlePr} landed onto ${candidateBaseMain.slice(0, 12)}`, bundlePr, { sourcePrs });

    const closedNow: number[] = [];
    for (const src of sourcePrs) {
      if (closeBundledSourcePr(src, bundlePr)) {
        closedNow.push(src);
      }
    }
    const finalRec: BundlePrRecord = {
      ...persisted.bundles[persistedBundleIdx]!,
      closedSourcePrs: closedNow,
    };
    persisted.bundles[persistedBundleIdx] = finalRec;
    persistNow();
    bundles.push(finalRec);
  }

  const findOpenBundleHoldingPr = (pr: number) =>
    persisted.bundles.find((b) => b.written && !b.landed && b.bundlePr > 0 && !closedBundleSet.has(b.bundlePr) && b.sourcePrs.includes(pr));

  // Step 5: Serial train for hotspot overlapping PRs (verify assembled candidate + restack + incremental state)
  for (const d of serialLane) {
    const openBundle = findOpenBundleHoldingPr(d.pr);
    if (openBundle) {
      emit('bundle-write-failed', `refused serial landing of PR #${d.pr} already in open unlanded bundle PR #${openBundle.bundlePr}`, openBundle.bundlePr, {
        sourcePrs: [d.pr],
        overlappingBundlePr: openBundle.bundlePr,
      });
      continue;
    }
    const serialBranch = `${candidateBranch}/serial-${d.pr}`;
    const deltaRef = [{ pr: d.pr, head: d.head, patchId: d.patchId }];
    const asm = ports.assembleCandidate({ branch: serialBranch, baseMain: candidateBaseMain, deltas: deltaRef, trailers: buildBundleTrailers([d]) });
    if (!asm.ok || !asm.candidateHead.trim()) continue;
    const verified = verifyCandidateCurrent('serial', serialBranch, deltaRef, buildBundleTrailers([d]), asm.candidateHead);
    if (!verified.ok) continue;
    const lr = ports.landPr({ pr: d.pr, candidateHead: verified.candidateHead, lane: 'serial', baseMain: verified.baseMain });
    if (lr.ok) {
      if (lr.newMainHead) candidateBaseMain = lr.newMainHead;
      landedSet.add(d.pr);
      persistNow();
      emit('serial-train-landed', `hotspot serial PR #${d.pr} landed individually`, d.pr, { files: d.files });
    }
  }

  // Step 6: Security-4 solo lane (never bundled, always solo assembly + gate + judgment)
  for (const d of securityLane) {
    if (d.judged !== 'pass') continue;
    const openBundle = findOpenBundleHoldingPr(d.pr);
    if (openBundle) {
      emit('bundle-write-failed', `refused security4 landing of PR #${d.pr} already in open unlanded bundle PR #${openBundle.bundlePr}`, openBundle.bundlePr, {
        sourcePrs: [d.pr],
        overlappingBundlePr: openBundle.bundlePr,
      });
      continue;
    }
    const sec4Branch = `${candidateBranch}/sec4-${d.pr}`;
    const deltaRef = [{ pr: d.pr, head: d.head, patchId: d.patchId }];
    const asm = ports.assembleCandidate({ branch: sec4Branch, baseMain: candidateBaseMain, deltas: deltaRef, trailers: buildBundleTrailers([d]) });
    if (!asm.ok || !asm.candidateHead.trim()) continue;
    const verified = verifyCandidateCurrent('security4', sec4Branch, deltaRef, buildBundleTrailers([d]), asm.candidateHead);
    if (!verified.ok) continue;
    const lr = ports.landPr({ pr: d.pr, candidateHead: verified.candidateHead, lane: 'security4', baseMain: verified.baseMain });
    if (lr.ok) {
      if (lr.newMainHead) candidateBaseMain = lr.newMainHead;
      landedSet.add(d.pr);
      persistNow();
    }
  }

  const nextState = snapshotState();
  saveSmartMergeV2State(opts.statePath, nextState);

  const metrics: SmartMergeV2Metrics = {
    conflictParked: parkedPrs.length,
    conflictsTotal,
    conflictsAutoResolved,
    autoResolveRate: conflictsTotal > 0 ? Number((conflictsAutoResolved / conflictsTotal).toFixed(4)) : 1,
    carryEligible,
    carryHits,
    carryRate: carryEligible > 0 ? Number((carryHits / carryEligible).toFixed(4)) : 1,
    restacks,
    gatesRun,
    judgmentsRun,
  };

  return {
    mainBefore,
    mainAfter: candidateBaseMain,
    carriedPrs,
    dedupedPrs,
    resolutions,
    parkedPrs,
    securitySoloPrs,
    serialTrainPrs,
    bundles,
    closedSourcePrs,
    structuralRepairCells,
    metrics,
    events,
    state: nextState,
  };
}
