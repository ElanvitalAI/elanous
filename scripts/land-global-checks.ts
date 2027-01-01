#!/usr/bin/env bun
// LAND-GLOBAL-CHECKS — 착지 게이트가 «전역 검사»를 바뀐 파일로 끌어온다.
//
// `pr land` 는 바뀐 파일만 본다. 그런데 저장소 전체를 훑는 정적 시험(전역 검사)은 «그 시험 파일»이
// 안 바뀌면 착지에서 한 번도 안 돈다 — 0.2.19 회귀 9 중 넷이 이 꼴이었다
// (hook-order-sweep #24719 · next.md B11 #24688 · machines 생성 Markdown #24729 · harness 하위 명령 목록 #24661).
//
// ⭐ 표는 «여기 한 곳»이다(경로 꼴 → 시험). 새 전역 검사를 붙이려면 이 표에 줄을 더한다.
// 재는 명령: `bun scripts/land-global-checks.ts` (표) · `bun scripts/land-global-checks.ts <바뀐 파일…>` (끌려오는 시험)

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isReleaseDevBumpPrIdentity, loadVersionBumpPolicy } from '../src/cli/pr-land-version-bump.js';
import type { SimAtLandPolicy } from '../src/kit/sim-at-land/index.js';
import type { SimWorldPack, SimWorldSummary } from '../src/ux-sim/sim-world/types.js';

type LandGlobalCheck = {
  /** 바뀐 파일 경로(저장소 루트 기준 · `/` 구분)에 대는 꼴. */
  pattern: RegExp;
  /** 끌려오는 전역 시험 파일. */
  test: string;
  /** 왜 이 꼴이 이 시험을 부르나 — 회귀 근거. */
  why: string;
};

/** 착지 게이트가 실물 판정하는 next.md 경로 꼴 — 이번 착지가 이 꼴을 바꿀 때만 next.md 판정(landNextMdGate)이 돈다. */
const NEXT_MD_PATTERN = /^release\/next\.md$/;

/** The road the clock starts every night (release-rocket → src/release-loop/release-graph-exec.ts) and what it reads. */
const NIGHTLY_RELEASE_PATTERN = /^(?:scripts\/announce-loop\/.+|src\/release-loop\/.+|graphs\/release-rocket\/.+|graphs\/policies\/release-[^/]+\.yaml|src\/cli\/release-graph-cli[^/]*\.ts)$/;
/** Its tests. The landing train reads the same six files from graphs/policies/land-train-suites.yaml (land-global-checks.test.ts holds the two equal). */
export const NIGHTLY_RELEASE_TESTS = [
  'src/release-loop/release-graph-exec.test.ts',
  'src/release-loop/release-graph-quick-surgery.test.ts',
  'src/cli/release-graph-cli.test.ts',
  'src/release-loop/cut-commit.test.ts',
  'src/release-loop/desktop-before-publish.test.ts',
  'src/release-loop/release-notes-brain.sim.test.ts',
] as const;

export const LAND_GLOBAL_CHECKS: readonly LandGlobalCheck[] = [
  { pattern: /^apps\/pwa\/.+\.tsx$/, test: 'test/hook-order-sweep.test.ts', why: 'PWA 컴포넌트 훅 순서(#24719)' },
  { pattern: NEXT_MD_PATTERN, test: 'scripts/release-story/draft.test.ts', why: '판 노트 초안·브랜드 규칙(#24688)' },
  // 초안 규칙(draft.test)은 노트 줄에 B11 이 «없음»을 단언하는 길이라 발행 판정과 자가 다르다 — 0.2.24 는
  //   next.md 의 «신설:» 한 줄로 컷 노드 notes-check 가 두 번 ✗ 났는데(10-12 01:28 · 01:51) 착지에서는 그 줄이 통과했다.
  //   착지 판정이 실제 next.md 를 발행과 같은 check() 로 보게 `landNextMdGate`(runLandGlobalChecksGate 안)가 판정 자를 맞춘다.
  { pattern: NEXT_MD_PATTERN, test: 'scripts/announce-loop/check-node.test.ts', why: '발행 노트 한국어 B11(0.2.24 notes-check)' },
  { pattern: /^docs\/ops\/machines\.yaml$/, test: 'test/machines-ledger-data.test.ts', why: '기계 원장 데이터 ↔ 생성 Markdown(#24729)' },
  // 새 CLI 하위 명령은 `src/index.ts` 또는 `src/cli/` 의 등록 모듈에서 생긴다 — 입구 목록 시험(#24661).
  { pattern: /^src\/(?:index|cli\/(?:[^/]+\/)*[^/]+)(?<!\.test)\.ts$/, test: 'src/index.test.ts', why: 'CLI 입구·하위 명령 목록(#24661)' },
  // src/cli/ 밖의 명령 등록 모듈(`*-cli.ts` · `*-cli-command.ts`)도 하위 명령을 더한다 — 10-11 #26232 가
  //   src/harness/harness-cli-command.ts 에 `harness progress` 를 더해 index.test 목록 스냅샷을 깨고 main 을 붉혔다.
  { pattern: /^src\/(?:[^/]+\/)+[^/]+-cli(?:-command)?(?<!\.test)\.ts$/, test: 'src/index.test.ts', why: 'src/cli 밖 명령 등록 모듈의 하위 명령 목록(10-11 #26232)' },
  // 그래프·플러그인·키트 YAML 이 내장 그림자 단계(stage/mode shadow · cutover_after > 0 · 합의율 관문)를 들이면 착지가 거부한다.
  { pattern: /^(?:graphs|plugins|src\/kit)\/.+\.ya?ml$/, test: 'scripts/ratchets/no-shadow-stage.test.ts', why: '내장 그림자 단계 금지(CEO 11-29 21:0x NO-SHADOW-STAGE)' },
  // 12-31 #65586: a repair nobody asked for changed a file the release reads, and none of the release's own tests ran.
  ...NIGHTLY_RELEASE_TESTS.map(test => ({ pattern: NIGHTLY_RELEASE_PATTERN, test, why: 'the release of the night (12-31 #65586)' })),
];

/** 바뀐 파일 → 끌려오는 전역 시험(표 순서 · 중복 없음). */
export function landGlobalChecks(changedFiles: readonly string[], table: readonly LandGlobalCheck[] = LAND_GLOBAL_CHECKS): string[] {
  const tests: string[] = [];
  for (const { pattern, test } of table) {
    if (!tests.includes(test) && changedFiles.some((file) => pattern.test(file.replace(/\\/g, '/')))) tests.push(test);
  }
  return tests;
}

export type LandGlobalChecksRun = { status: number | null; output: string; error?: string };

const CHECK_NODE_SCRIPT = join(import.meta.dir, 'announce-loop', 'check-node.ts');

type NextMdFinding = { rule: string; file: string; line: number; text: string };

/** 발행 notes-check 와 같은 check()(scripts/announce-loop/check-node.ts)에 «실제 저장소의» release/next.md 를 넣고
 * «착지» 범위(--landing)로 돈다 — gh·fetch 없이 B11·B8·공유 줄 규칙만(B1·B10 네트워크 검사는 발행 판정에만 있다). */
function runNextMdCheck(cwd: string): LandGlobalChecksRun {
  const dir = mkdtempSync(join(tmpdir(), 'land-next-md-'));
  const prfaq = join(dir, 'prfaq.md');
  writeFileSync(prfaq, '');
  try {
    // The parent may itself be a release graph node. Its context points at temporary graph outputs
    // (including docs worktrees already removed by the time pr land runs); this checker must inspect
    // the checkout paths passed below instead of inheriting that unrelated graph input.
    const env = { ...process.env };
    delete env.ELANOUS_GRAPH_CONTEXT;
    const r = spawnSync('bun', [CHECK_NODE_SCRIPT, '--landing', '--prfaq', prfaq, '--files', 'release/next.md'], {
      cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 60_000, env,
    });
    return { status: r.status, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}`, ...(r.error ? { error: r.error.message } : {}) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * 착지 게이트가 실제 release/next.md 를 발행 판정과 같은 check() 로 본다 — 0.2.24 어긋남(착지 통과 · 발행 B11 ✗) 수리.
 * ⚠️ 파일이 없으면 «해당 없음»으로 통과한다(착지 게이트는 무대의 실물만 본다).
 * 호출부(runLandGlobalChecksGate)는 이번 착지의 바뀐 파일에 release/next.md 가 있을 때만 부른다 —
 *   next.md 를 건드리지 않은 PR 은 main 의 next.md 상태에 영향을 받지 않는다.
 * 판정 범위는 «착지»(--landing) — B11·B8·공유 줄 규칙만. B1(PR 참조)·B10(링크) 네트워크 검사는 발행 판정에만 있다.
 */
export function landNextMdGate(cwd: string, io: { log: (message: string) => void; error: (message: string) => void }): boolean {
  const nextMd = join(cwd, 'release', 'next.md');
  if (!existsSync(nextMd)) return true;
  const result = runNextMdCheck(cwd);
  if (result.error !== undefined || result.status === null) {
    throw new Error(`release/next.md 발행 노트 검사 러너가 못 돌았다 — ${result.error ?? 'status=null'}`);
  }
  if (result.status === 0) {
    io.log('✓ land-global-checks: 실제 release/next.md 발행 노트 검사(check-node) PASS — 위반 0.');
    return true;
  }
  let findings: NextMdFinding[] = [];
  const jsonLine = result.output.split(/\r?\n/).find((line) => line.trim().startsWith('{'));
  if (jsonLine !== undefined) {
    try { findings = (JSON.parse(jsonLine) as { findings?: NextMdFinding[] }).findings ?? []; } catch { findings = []; }
  }
  if (findings.length === 0) {
    io.error(`✗ land-global-checks: 실제 release/next.md 발행 노트 검사(check-node)가 실패했다(종료 ${result.status}) — ${result.output.trim().split(/\r?\n/).at(-1) ?? ''}`);
  }
  for (const f of findings) {
    io.error(`✗ land-global-checks: 실제 release/next.md — 발행 노트 검사(check-node) 위반 ${f.rule} ${f.file}:${f.line} ${f.text.trim()}`);
  }
  io.error('✗ land-global-checks: scripts/land-global-checks.ts blocked pr land — 실제 release/next.md 가 발행 notes-check(check-node) 판정에서 위반했다. 발행 판정과 착지 판정의 B11 자를 맞추려면 노트를 고치고 착지하라.');
  return false;
}

export interface LandSimContext {
  readonly pr: number;
  readonly head: string;
  readonly base: string;
  readonly receiptDirs?: readonly string[];
  readonly basePacks?: readonly SimWorldPack[];
  readonly headPacks?: readonly SimWorldPack[];
  readonly summaries?: readonly SimWorldSummary[];
  readonly policy?: SimAtLandPolicy;
}

export interface LandPrIdentity {
  readonly branch?: string;
  readonly title?: string;
  readonly diff?: string;
  readonly base?: string;
}

type LandGlobalChecksGateIo = {
  changedFiles: readonly string[];
  cwd: string;
  log: (message: string) => void;
  error: (message: string) => void;
  /** 시험 주입용 — 기본은 결정적 러너(`scripts/test-deterministic.ts`)로 끌려온 시험만 돌린다. */
  runTests?: (tests: readonly string[], cwd: string) => LandGlobalChecksRun;
  /** SIM-AT-LAND-NOT-RAIL — PR 착지 컨텍스트가 주어지면 감독·그래프·시뮬 등록 PR 의 바뀐 장면 영수를 검사한다. */
  simContext?: LandSimContext;
  /** RELEASE-DEVBUMP-NEXTMD-CHECK-FU — 발행 파이프 version-dev-bump PR 신원 확인용 컨텍스트. */
  prIdentity?: LandPrIdentity;
};

/**
 * RELEASE-DEVBUMP-NEXTMD-CHECK-FU: check whether this landing matches a release-pipeline
 * `version-dev-bump` PR identity under `graphs/policies/review-exempt.yaml` so clearing
 * shipped lines from `release/next.md` does not fail on pre-existing B11 headings (e.g. `## 알려진 문제`).
 */
export function shouldExemptNextMdGateForDevBump(
  cwd: string,
  prIdentity: LandPrIdentity,
): { exempt: true; files: string[] } | { exempt: false; reason: string } {
  const policy = loadVersionBumpPolicy(cwd) ?? loadVersionBumpPolicy();
  if (!policy) return { exempt: false, reason: 'review-exempt.yaml unreadable or missing version_bump_only' };
  let diff = prIdentity.diff;
  if (diff === undefined) {
    const args = prIdentity.base ? ['diff', '-U0', `${prIdentity.base}...HEAD`] : ['diff', '-U0', 'HEAD'];
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    diff = !r.error && r.status === 0 ? r.stdout : '';
    let fromWorktree = !prIdentity.base;
    if (!diff.trim() && prIdentity.base) {
      const worktreeDiff = spawnSync('git', ['diff', '-U0', 'HEAD'], { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      if (!worktreeDiff.error && worktreeDiff.status === 0) {
        diff = worktreeDiff.stdout;
        fromWorktree = true;
      }
    }
    // RELEASE-TAIL-DEVBUMP-B11: when reading an uncommitted worktree diff, fail closed if any untracked
    // file exists so an uninspected untracked draft or stray artifact can never slip past version_bump_only.
    if (fromWorktree) {
      const status = spawnSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
        cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      });
      if (status.error || status.status !== 0) return { exempt: false, reason: 'worktree git status failed' };
      if (status.stdout.split(/\r?\n/).some((line) => line.startsWith('?? '))) return { exempt: false, reason: 'untracked files present in dev-bump worktree' };
    }
  }
  const verdict = isReleaseDevBumpPrIdentity({ diff, branch: prIdentity.branch, title: prIdentity.title }, policy);
  if (verdict.ok && verdict.skipNextMdB11) return { exempt: true, files: verdict.files };
  // RELEASE-NEXT-MD-CLEAR: 면제가 조용히 실패하면 다음 dev-bump가 B11에서 막혀도 로그에 아무
  // 흔적이 남지 않았다(0.4.2 사고). 실패 사유를 남긴다 — B11 게이트 자체는 그대로 fail-closed.
  return { exempt: false, reason: verdict.ok ? 'policy skipNextMdB11 미설정' : verdict.reason };
}

function readPacksAtRev(rev: string, cwd: string): SimWorldPack[] {
  const { loadSimWorldPack } = require('../src/ux-sim/sim-world/kernel.js') as typeof import('../src/ux-sim/sim-world/kernel.js');
  const { SIM_WORLD_IDS } = require('../src/ux-sim/sim-world/types.js') as typeof import('../src/ux-sim/sim-world/types.js');
  const dir = mkdtempSync(join(tmpdir(), 'land-sim-packs-'));
  try {
    mkdirSync(dir, { recursive: true });
    const packs: SimWorldPack[] = [];
    for (const world of SIM_WORLD_IDS) {
      const r = spawnSync('git', ['show', `${rev}:src/ux-sim/worlds/sim-world-${world}.yaml`], { cwd, encoding: 'utf8' });
      if (r.error || r.status !== 0) { packs.push({ schema: 1, world, scenarios: [] }); continue; }
      writeFileSync(join(dir, `sim-world-${world}.yaml`), r.stdout);
      packs.push(loadSimWorldPack(world, dir));
    }
    return packs;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * SIM-AT-LAND-NOT-RAIL — single landing-stage sim verification gate.
 * - Non-trigger PRs skip simulation completely (returns true).
 * - Supervisor/graph/sim-registry PRs reuse existing same-head seed 1..5 both-engine receipts for changed scenes (no duplicate run).
 * - Missing/stale receipts fail closed with exact missing matrix entries.
 */
export function landSimGate(io: {
  readonly changedFiles: readonly string[];
  readonly cwd: string;
  readonly log: (message: string) => void;
  readonly error: (message: string) => void;
  readonly simContext: LandSimContext;
}): boolean {
  const {
    assessLandSimEvidence,
    collectSimSummariesFromDirs,
    formatLandSimReceiptLine,
    loadSimAtLandPolicy,
    selectChangedLandSimScenes,
    touchesSimAtLandPaths,
  } = require('../src/kit/sim-at-land/index.js') as typeof import('../src/kit/sim-at-land/index.js');
  const { loadSimEvidencePolicy } = require('../src/kit/requirement-judge/sim-evidence.js') as typeof import('../src/kit/requirement-judge/sim-evidence.js');
  const ctx = io.simContext;
  const policy = ctx.policy ?? loadSimAtLandPolicy();
  if (policy.error) {
    io.error(`[sim-at-land] FAIL policy unreadable: ${policy.error}`);
    return false;
  }
  if (!touchesSimAtLandPaths(io.changedFiles, policy)) {
    const skipped = assessLandSimEvidence({
      pr: ctx.pr, head: ctx.head, selection: { triggered: false, scenes: [], removed: [] }, summaries: [], policy,
    });
    io.log(formatLandSimReceiptLine(ctx.pr, ctx.head, skipped));
    return true;
  }
  const basePacks = ctx.basePacks ?? readPacksAtRev(ctx.base, io.cwd);
  const headPacks = ctx.headPacks ?? readPacksAtRev(ctx.head, io.cwd);
  const selection = selectChangedLandSimScenes(io.changedFiles, basePacks, headPacks, policy);
  const summaries = ctx.summaries ?? (() => {
    const dirs = ctx.receiptDirs ?? [
      ...(process.env.ELANOUS_LAND_SIM_RECEIPTS ? [process.env.ELANOUS_LAND_SIM_RECEIPTS] : []),
      ...loadSimEvidencePolicy().roots,
    ];
    return collectSimSummariesFromDirs(dirs);
  })();
  const result = assessLandSimEvidence({ pr: ctx.pr, head: ctx.head, selection, summaries, policy });
  const line = formatLandSimReceiptLine(ctx.pr, ctx.head, result);
  if (result.ok) {
    io.log(line);
    return true;
  }
  io.error(line);
  for (const gap of result.missing.slice(0, 15)) io.error(`[sim-at-land] missing: ${gap}`);
  const head12 = ctx.head.slice(0, 12).toLowerCase();
  const sample = selection.scenes[0];
  if (sample) {
    io.error(`[sim-at-land] run: eln --test sim world run ${sample.world} --seed 1 --engine both --only ${sample.scenario} --run-id ${ctx.pr}-${head12}-s1-${sample.scenario}`);
  }
  return false;
}

function runDeterministic(tests: readonly string[], cwd: string): LandGlobalChecksRun {
  const r = spawnSync('bun', ['run', 'scripts/test-deterministic.ts', ...tests], {
    cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 15 * 60_000,
  });
  return { status: r.status, output: `${r.stdout ?? ''}\n${r.stderr ?? ''}`, ...(r.error ? { error: r.error.message } : {}) };
}

/**
 * 반환: true = 해당 없음 또는 끌려온 시험 통과 · false = 끌려온 시험이 실패했다(착지를 막는다).
 * 실물 next.md 판정(landNextMdGate)은 이번 착지가 release/next.md 를 바꿀 때만 돈다 — 머리 주석의
 * «바뀐 파일 꼴로 끌어온다» 계약을 따른다. next.md 를 건드리지 않은 PR 은 main 의 next.md 상태를 보지 않는다.
 * SIM-AT-LAND-NOT-RAIL: `simContext` 가 주어지면 감독·그래프·시뮬 등록 PR 의 바뀐 장면 영수를 착지 단계 한 곳에서 검사한다.
 * ⛔ 러너가 «못 돌았다»(spawn 실패·시간 초과)면 던진다 — 호출부(`gateVerdict`)가 「검사 못 함」으로 말한다.
 */
export function runLandGlobalChecksGate(io: LandGlobalChecksGateIo): boolean {
  if (io.changedFiles.some((file) => NEXT_MD_PATTERN.test(file.replace(/\\/g, '/')))) {
    const devBump = io.prIdentity ? shouldExemptNextMdGateForDevBump(io.cwd, io.prIdentity) : { exempt: false as const, reason: 'prIdentity 미전달' };
    if (devBump.exempt) {
      io.log(`✓ land-global-checks: version-dev-bump PR 신원 — release/next.md B11 검사 면제 (graphs/policies/review-exempt.yaml · ${devBump.files.join(' · ')})`);
    } else {
      // RELEASE-NEXT-MD-CLEAR(결함 2): 면제 판정 실패 사유를 로그에 남긴다 — 침묵은 0.4.2 dev-bump
      // 붕괴를 진단 불능으로 만들었다. 게이트는 여전히 fail-closed(B11 그대로 검사).
      io.log(`ℹ land-global-checks: version-dev-bump 면제 미발동 — ${devBump.reason} · release/next.md B11 검사 진행`);
      if (!landNextMdGate(io.cwd, io)) {
        return false;
      }
    }
  }
  if (io.simContext) {
    if (!landSimGate({ changedFiles: io.changedFiles, cwd: io.cwd, log: io.log, error: io.error, simContext: io.simContext })) return false;
  }
  const tests = landGlobalChecks(io.changedFiles);
  if (tests.length === 0) {
    io.log(`[land-global-checks] 해당 없음 — 바뀐 파일 ${io.changedFiles.length}개가 전역 검사 표(${LAND_GLOBAL_CHECKS.length}줄)의 꼴에 안 걸린다.`);
    return true;
  }
  io.log(`[land-global-checks] 전역 검사 ${tests.length}개를 끌어온다: ${tests.join(' · ')}`);
  const result = (io.runTests ?? runDeterministic)(tests, io.cwd);
  if (result.error !== undefined || result.status === null) {
    throw new Error(`전역 검사 러너가 못 돌았다 — ${result.error ?? 'status=null'}`);
  }
  if (result.status !== 0) {
    const tail = result.output.split('\n').filter((line) => /\(fail\)|^\s*\d+ (pass|fail)|^Ran /.test(line)).slice(-12);
    for (const line of tail) io.error(`[land-global-checks] ${line.trim()}`);
    return false;
  }
  return true;
}

if (import.meta.main) {
  const changed = process.argv.slice(2);
  if (changed.length === 0) {
    console.log(`전역 검사 표 ${LAND_GLOBAL_CHECKS.length}줄`);
    for (const row of LAND_GLOBAL_CHECKS) console.log(`${row.pattern.source} → ${row.test} · ${row.why}`);
  } else {
    const tests = landGlobalChecks(changed);
    console.log(`끌려오는 전역 시험 ${tests.length}개${tests.length ? `: ${tests.join(' · ')}` : ''}`);
  }
}
