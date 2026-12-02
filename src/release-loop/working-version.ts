// WORK-NEXT-AFTER-CUT (0.3.40 · 대표 11-29 05:1x «지금 버전 발행과 상관없이 3.40 계속 진행하고 있어야 합니다»).
//
// S: the 0.3.39 cut ran 04:02 KST (release/0.3.39 = e46431d). `eln work next` and every steward that pairs hands with cells
//    (dsp claim-for · resource steward · OP planner · pulse throughput supply · SeatAssign) read «the current
//    board» = 0.3.39, whose READY cells were 0 → «work next rc 3 — 일감 0» for ~4 h while the 0.3.40 board held 326 🟡 cells.
// C: the board pointer (current-board.json) flips only at publish (the release graph's board-flip step) and the dev-bump
//    comes after it — so between cut and publish (2 h+ every night) nothing a hand lands can reach the board it reads.
// Q: which board should a hand WORK on, as opposed to which board is «current» for release tooling?
// A: one resolver. The working version is the current board, unless that board's cut is done — its schedule `cutAt` has
//    passed AND the cut really happened (`<release home>/cut.json` written by the cut step, or a `release/<v>` branch) —
//    then the next scheduled version (release schedule rows in version order · 0.3.39 → 0.3.40 · 0.3.40 → 0.4.1; never a
//    computed +1). Release tooling keeps `activeBoardVersion()`; only the pairing paths read this. An explicit
//    `--version` always wins over it (callers pass it before asking).
//
// 세 얼굴: 관측 = the returned `line` (printed by `eln work next` · in the pulse snapshot) ⊕ one `release.working-version`
//          log row whenever the answer changes in a process ·
//          판단 근거 = schedule cutAt ⊕ cut evidence (cut.json / release branch) — facts, no LLM, no clock-only guess ·
//          수복과 인계 = an unreadable schedule or cut fact = the current board (the pre-fix answer · never a wrong jump);
//          when the board flips at publish the board's own cut is in the future again and the answer is the board.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareBoardVersions, isBoardVersion } from './current-board.js';

export type CutEvidence = 'cut.json' | 'cut.sha' | 'graph-cut' | 'release-branch';

/** `board` = the current board (its cut is not done) · `cut-done` = moved past a done cut to the next scheduled version ·
 *  `cut-done-no-next` = the board's cut is done but no later version is scheduled (stays on the board). */
export type WorkingVersionReason = 'board' | 'cut-done' | 'cut-done-no-next';

export interface WorkingVersion {
  /** The board hands work on (x.y.z). */
  readonly version: string;
  /** The current board pointer it started from (x.y.z). */
  readonly board: string;
  readonly reason: WorkingVersionReason;
  /** The done cuts walked past, oldest first. */
  readonly passed: readonly { readonly version: string; readonly cutAt: string; readonly evidence: CutEvidence }[];
  /** One human line: what was chosen and why. */
  readonly line: string;
}

export interface WorkingVersionFacts {
  readonly nowMs: number;
  /** Release schedule rows (any order). */
  readonly schedules: readonly { readonly version: string; readonly cutAt: string }[];
  /** Did the cut of `version` really happen? null = no evidence (not cut yet, or unreadable). */
  readonly cutEvidence: (version: string) => CutEvidence | null;
}

const bare = (v: string): string => v.trim().replace(/-.*$/u, '');

/** Pure: the working version for `boardRaw` under `facts`. */
export function resolveWorkingVersion(boardRaw: string, facts: WorkingVersionFacts): WorkingVersion {
  const board = bare(boardRaw);
  const rows = facts.schedules.filter((r) => isBoardVersion(r.version)).slice().sort((a, b) => compareBoardVersions(a.version, b.version));
  const passed: Array<{ version: string; cutAt: string; evidence: CutEvidence }> = [];
  let version = board;
  let noNext = false;
  for (let guard = 0; guard <= rows.length && isBoardVersion(version); guard++) {
    const row = rows.find((r) => r.version === version);
    const cutMs = row ? Date.parse(row.cutAt) : NaN;
    if (!row || !Number.isFinite(cutMs) || cutMs > facts.nowMs) break;
    let evidence: CutEvidence | null = null;
    try { evidence = facts.cutEvidence(version); } catch { evidence = null; }
    if (!evidence) break;
    const next = rows.find((r) => compareBoardVersions(r.version, version) > 0);
    if (!next) { noNext = true; passed.push({ version, cutAt: row.cutAt, evidence }); break; }
    passed.push({ version, cutAt: row.cutAt, evidence });
    version = next.version;
  }
  const reason: WorkingVersionReason = version !== board ? 'cut-done' : noNext ? 'cut-done-no-next' : 'board';
  const cuts = passed.map((p) => `${p.version} cut done (cutAt ${p.cutAt} passed · ${p.evidence})`).join(' · ');
  const line = reason === 'cut-done'
    ? `working version ${version} — board ${board}: ${cuts} → next scheduled ${version} (the board flips at publish)`
    : reason === 'cut-done-no-next'
      ? `working version ${version} — board ${board}: ${cuts} · no later version scheduled (stays on the board)`
      : `working version ${version} — board ${board} (its cut is not done)`;
  return { version, board, reason, passed, line };
}

/** Live cut evidence: `<root>/release/<v>/cut.json` under the instance or ledger root (the cut step writes it), else a
 *  local `release/<v>` ref in the dev repo (`ELANOUS_REPO`, else the code checkout's own git). Throws nothing. */
export function liveCutEvidence(version: string, input: { roots?: readonly string[]; repo?: string | null } = {}): CutEvidence | null {
  if (!isBoardVersion(version)) return null;
  const roots = input.roots ?? (() => {
    const r = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const out: string[] = [];
    try { out.push(r.effectiveInstanceRoot()); } catch { /* none */ }
    try { out.push(r.releaseLedgerRoot()); } catch { /* none */ }
    return [...new Set(out)];
  })();
  for (const root of roots) { try { if (existsSync(join(root, 'release', version, 'cut.json'))) return 'cut.json'; } catch { /* next */ } }
  // CUT-NEXT-BOARD: the cut receipt (cut.sha — a hand cut writes it before cut.json) and the release graph's own cut step
  for (const root of roots) { try { if (readFileSync(join(root, 'release', version, 'cut.sha'), 'utf8').trim()) return 'cut.sha'; } catch { /* next */ } }
  for (const root of roots) {
    try {
      const st = JSON.parse(readFileSync(join(root, 'release-graph', version, 'state.json'), 'utf8')) as { kind?: string; steps?: Record<string, { status?: string }> };
      if (st.kind !== 'rehearsal' && st.steps?.cut?.status === 'done') return 'graph-cut';
    } catch { /* next */ }
  }
  const repo = input.repo !== undefined ? input.repo : liveDevRepo();
  if (!repo) return null;
  const refs = [`refs/remotes/origin/release/${version}`, `refs/heads/release/${version}`];
  // WORK-NEXT-GIT-SINGLE-FLIGHT — the ref files first (no git process per hand poll); git only when the refs are unreadable.
  try {
    const kit = require('../kit/git-read-cache/index.js') as typeof import('../kit/git-read-cache/index.js');
    if (kit.refsReadable(repo)) return refs.some((ref) => kit.readRefSha(repo, ref) !== null) ? 'release-branch' : null;
  } catch { /* git below */ }
  for (const ref of refs) {
    try {
      const r = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8', timeout: 5_000 });
      if (r.status === 0 && r.stdout.trim()) return 'release-branch';
    } catch { /* next */ }
  }
  return null;
}

/** The dev repo for the release-branch fact: `ELANOUS_REPO`, else the throughput controller's resolver (config repo.path ·
 *  code root · HQ repo). A config-dir universe (test · sim) never reads the operating repo — cut.json only. */
function liveDevRepo(): string | null {
  const env = process.env.ELANOUS_REPO?.trim();
  if (env) return env;
  try {
    const { getElanousConfigDirOverride } = require('../elanous-config-dir.js') as typeof import('../elanous-config-dir.js');
    if (getElanousConfigDirOverride()) return null;
    return (require('../loops/throughput-controller-live.js') as typeof import('../loops/throughput-controller-live.js')).resolveDevRepoRoot();
  } catch { return null; }
}

/**
 * The next release after `version` — the first release schedule row above it in version order (0.3.40 → 0.4.1 on the 0.4
 * line · never a computed +1). null = no later row, or the schedule store is unreadable (callers keep their own fallback).
 * RELEASE-CUT-TRIGGER-OWNER: the cut-time rollover and the publish board flip used +1 (0.3.40 → 0.3.41) on 11-30.
 */
export function nextScheduledVersion(version: string, opts: { ledgerRoot?: string; schedules?: readonly { readonly version: string }[] } = {}): string | null {
  const v = bare(version);
  if (!isBoardVersion(v)) return null;
  let rows: readonly { readonly version: string }[];
  if (opts.schedules) rows = opts.schedules;
  else {
    try {
      const { releaseLedgerRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
      const root = opts.ledgerRoot ?? releaseLedgerRoot();
      if (!existsSync(join(root, 'release', 'features.sqlite'))) return null;
      rows = (require('./feature-store.js') as typeof import('./feature-store.js')).readSchedules(root);
    } catch { return null; }
  }
  const later = rows.map((r) => r.version).filter((x) => isBoardVersion(x) && compareBoardVersions(x, v) > 0).sort(compareBoardVersions);
  return later[0] ?? null;
}

let lastLogged = '';

/** The live working version. `board` = the current board pointer to start from (default `activeBoardVersion()`). */
export function liveWorkingVersion(opts: { board?: string; nowMs?: number; ledgerRoot?: string; cutEvidence?: (v: string) => CutEvidence | null } = {}): WorkingVersion {
  // the RAW pointer (boardVersion() is already this walk's answer since CUT-NEXT-BOARD — starting there would hide the reason)
  const board = opts.board ?? (require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js')).rawBoardVersion();
  const schedules = (() => {
    try {
      const { releaseLedgerRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
      const root = opts.ledgerRoot ?? releaseLedgerRoot();
      if (!existsSync(join(root, 'release', 'features.sqlite'))) return [];
      return (require('./feature-store.js') as typeof import('./feature-store.js')).readSchedules(root).map((r) => ({ version: r.version, cutAt: r.cutAt }));
    } catch { return []; }
  })();
  const result = resolveWorkingVersion(board, { nowMs: opts.nowMs ?? Date.now(), schedules, cutEvidence: opts.cutEvidence ?? ((v) => liveCutEvidence(v)) });
  const key = `${result.board}>${result.version}:${result.reason}`;
  if (key !== lastLogged) {
    lastLogged = key;
    try {
      (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('release', 'working-version',
        { version: result.version, board: result.board, reason: result.reason, passed: result.passed.map((p) => `${p.version}:${p.evidence}`), line: result.line });
    } catch { /* observation never blocks a read */ }
  }
  return result;
}

/** The board hands work on now — {@link liveWorkingVersion}'s version. An unreadable resolver = the current board. */
export function workingBoardVersion(board?: string): string {
  try { return liveWorkingVersion(board !== undefined ? { board } : {}).version; }
  catch { return bare(board ?? (require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js')).rawBoardVersion()); }
}
