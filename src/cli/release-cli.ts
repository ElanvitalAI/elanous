// `elanous release` — 공개 배포 한 판을 «명령»으로 (버전 매뉴얼 내부 문서 `MANUAL-versioning-and-release-2026-09-25` §A).
//
//   elanous release prepare --version <x.y.z[-rc.N]> [--source <ref>] [--out <dir>] [--notes-from <ref>] [--skip-e2e]
//   elanous release publish --dir <prepare 산출> --notes-file <본문> [--yes]
//   elanous release tag --version <x.y.z> --source <commit> [--yes]
//   elanous release verify  [--version <x.y.z>]
//   elanous release notes   --from <ref> [--to <ref>]
//   elanous release run     --version <x.y.z> [--prerelease rc] [--main-cut | --cut-commit <sha>] [--publish-at <iso>] [--gate-executor <pod|host> [--gate-host <ssh-host>]] [--dry-run] [--json] [--if-ready] [--force-new]
//   elanous release resume  --run <runId> --from <node> [--waive <node> --reason <text>] [--accepted-regressions <json>] [--gate-executor <pod|host> [--gate-host <ssh-host>]] [--gate-pod-pool <pool>] [--json]
//   elanous release auto-start [--window-minutes <n>] [--apply] [--json]
//   elanous release recover --run <runId> --pick <sha...> [--from export-check] [--command-root <path>] [--repo-root <path>] [--no-partial] [--json]
//   elanous release recover-landing --run <runId> --merge <full-sha> [--from export-check] [--repo-root <path>] [--no-partial] [--json]
//   elanous release rehearsal tick [--apply] [--checkout <dir>] [--shards <n>] [--remote <host>] [--recovery-run <id>] [--json]
//   elanous release preflight --version <x.y.z> [--publish-at <iso>] [--json]   (컷 − 60분 main export 포함 사전 점검 · 읽기 전용 · ⛔ 있으면 exit 1)
//   elanous release cut-branch --version <x.y.z> [--base <sha>] --pick <sha>... [--repo-root <path>] [--append] [--dry-run]
//     (--append 에서 --base 생략: 런 원장 version-release 기록 또는 release/<v> 끝의 첫 부모에서 스스로 찾는다)
//
// 🩸 계기(2026-09-25 v0.1.0 첫 공개): 손으로 밟은 절차에서 둘을 빠뜨릴 뻔했다 — 공개본 git 커밋(판 커밋이 공개본 커밋이 된다) ·
//    PWA 빌드(빌드 산출은 공개본에 안 실린다 → 빠뜨리면 «웹 화면 없는 판»). 절차를 명령으로 굳힌다.
// ⛔ prepare 는 «네트워크에 아무것도 쓰지 않는다»(공개 저장소를 «읽기»로 clone 만 한다) — 쓰는 것은 publish 뿐이고 `--yes` 가 있어야 한다.
//    공개는 되돌릴 수 없다(그 판은 영구히 공개 라이선스).
// ⛔ 공개본은 «원본 매니페스트»(`release/public-export.yaml`)대로만 만든다 — 매매 실행 코드는 그 매니페스트가 이미 뺀다(🅢 #20529).
import { planYank, type PublishStep, type ReleaseInfo } from './release-yank-plan.js';
export { planYank, type PublishStep, type ReleaseInfo } from './release-yank-plan.js';
import { parseInstalledVersionLine } from '../version/installed-version-line.js';
import { verifyFailureCauses } from '../kit/release-desktop-gate/index.js';
import { spawn, spawnSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { fileDigest, lookupFileTrace } from '../release-loop/file-trace.js';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Option, type Command } from 'commander';
import { debug } from '../debug/log.js';
import { codeRevision } from '../version/code-revision.js';
import { effectiveInstanceRoot, releaseLedgerRoot } from '../instance/resolve.js';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { envLiteral } from '../platform/env-literal.js';
import { firstRunEnvironment, isNexusFirstRunPass, type NexusFirstRunReceipt } from '../../scripts/release-loop/nexus-first-run.js';
import { getUserConfig } from '../user-config/reader.js';
import { copiedRowLine } from '../kit/goal-contract/copied-rows.js';
import { addItem, addItems, cellDoor, parseChecklistBulkFile, cellsReferencingDoc, claimItem, decodeClaimHistoryEntry, inspectChecklistTargetPaths, lintDocRefs, listChecklist, normalizeRefs, noteDispatchSkip, ownerMatches, parseOwner, parityGap, refRoots, removeItem, renderRefsStatus, seedFromRoadmap, setItems, unassignItem, type ChecklistStatus, type ChecklistDisposition, type ChecklistKind, type ChecklistDispatchKind } from '../release-loop/checklist.js';
import * as features from '../release-loop/feature-store.js';
import { evidencePlan, fetchMergedChecklistPrs, landedButYellow, type MergedPrRunner } from '../release-loop/landed-but-yellow.js';
import { formatSchedule, getSchedule, listSchedules, planIncrementalSweepTick, setSchedule } from '../release-loop/release-schedule.js';
import { readSweepCertificate } from '../../scripts/release-loop/sweep-cert.js';
import { mergedPrsLast24h, placeCell, planPullForward, pullForwardPlacementConfig, rebalance, seatMove, seatMoveMany, type PlacementPriority } from '../release-loop/placement.js';
import { reconcileStrandedBoards } from '../release-loop/cut-rollover.js';
import { readTrafficSignal } from '../seat-loop/traffic-signal.js';
import { parseRubric, parseRubricS, readRubricItems, rubricGrade, rubricScore } from '../release-loop/rubric.js';
import { writeStdoutJson } from './stdout-json.js';
import { CliUserError } from './cli-user-error.js';
import { checklistContractOpt, CONTRACT_OPTION_HELP, doneProofOpt, prepareChecklistAmend, REASON_OPTION_HELP, reportChecklistAmend } from './release-checklist-amend.js';
import { assertManualSeatClaimOpenPrOwner, type ManualSeatClaimDeps } from './release-manual-seat-claim.js';
import { hqCliWriteAllowed, type HqDeps } from '../hq/hq.js';
import { fileLeaseStore } from '../hq/lease.js';
import { isIsolatedLedgerWriteRoot } from '../hq/ledger-write-target.js';
import { runUnattendedRelease, type UnattendedReleaseDeps } from '../../scripts/release-loop/unattended-release.js';
import { releaseLoopGraphId } from '../loops/trigger-release-readiness.js';
import { readGraphContext } from '../../scripts/release-loop/node-verdict.js';
import { runNpmPublish, type NpmPublishContext, type NpmPublishResult } from '../../scripts/release-loop/npm-publish-node.js';
import { publishAtError } from '../../scripts/release-loop/publish-at.js';
import { gitPushTimeoutMs } from '../git-fs/push-policy.js';
import { cutReleaseBranch } from '../../scripts/release-loop/cut-branch.js';
import { planResumeReleaseRun, recoverLandingPartialOption, recoverReleaseRun, recoverReleaseRunFromLanding, resumeReleaseRun, ReleaseRecoverStopped, type RecoverReleaseDeps } from '../../scripts/release-loop/resume-release.js';
import type { AcceptedRegression } from '../../scripts/release-loop/resume.js';
import type { PrereleaseKind } from '../../scripts/release-loop/release-version.js';
import { releaseReadiness } from '../../scripts/release-loop/release-readiness.js';
import { runReleaseIfReady } from './release-run-if-ready.js';
import { ReleaseRunClaimConflict, findActiveReleaseRun, readActiveForceReleaseRun, isPidAlive, readReleaseRunLock, withDirectReleaseRunLock, withForceReleaseRunMarker } from './release-single-flight.js';
import { assertReleaseCliFresh, formatCountdown, formatPreflight, releasePreflight, releaseRunLaunchRefusal, runReleaseCountdown } from '../../scripts/release-loop/preflight.js';
import { defaultReleaseGraphRunsRoot, formatPublishProposal, measurePublishWindow, proposePublishAt, publishWindowWarning } from '../../scripts/release-loop/publish-window.js';
import { autoStartScheduledRelease, type AutoStartDeferral } from '../release-loop/auto-start.js';
import { runRehearsalTick, type RehearsalDeps } from '../release-loop/rehearsal.js';
import { landingFreezeMessage, LandingFrozenError, readLandingFreeze } from '../release-loop/landing-freeze.js';
import { appendGateShardLifecycleState, gateShardLedgerPath, latestGateShardLedger, latestGateShardLedgerAttempts, readGateShardLedger } from '../release-loop/gate-shard-ledger.js';
import { gateShardsPath, mergeGateShardBoardChanges, readGateShards, updateGateShards } from '../release-loop/gate-shards.js';
import { formatLightRc, runLightRc, type LightRcDeps } from '../release-loop/light-rc.js';
import { applyWatchList, formatGateHistory, gateHistory, ghMergedPrs } from '../../scripts/release-loop/gate-history.js';
import { registerRfcCommands } from './rfc-cli.js';
import { checklistCodenames, checklistVersion, isReleaseVersion, readChecklistContext, registerChecklistReadCommands, type ChecklistEvidenceReader } from './release-checklist-read-cli.js';
import { syncLinearProgress } from '../decisions/linear-progress-sync.js';
import { registerReleaseRunStatusCommand } from './release-run-status-cli.js';
import { registerReleaseGraphCommands } from './release-graph-cli.js';
import { registerReleaseCadenceCommands } from './release-cadence-cli.js';
import { registerReleaseCurrentCommands } from './release-current-cli.js';
import { registerReleaseCritpathCommand } from './release-critpath-cli.js';
import { registerReleaseRevisionCommands } from './release-revision-cli.js';
import {
  findStagedDesktopDmg,
  resolveDesktopSigningOptions,
  signAndNotarizeDesktopDmgWithReceipt,
  type DesktopDmgReceipt,
  type SigningOptions,
} from '../self-implement/desktop-sign-notarize.js';
import { appendRunLedgerEntry } from '../self-implement/run-ledger.js';
import { desktopSignNotarizeRunStep } from '../self-implement/runtime-overlay-run-steps.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

export const GATE_SHARD_JSON_PAGE_MAX_BYTES = 60_000;

/** Pin release-run freshness in tests so child CLIs do not observe a moving origin/main ref. */
export function releaseCliFreshnessCutRevision(explicitCut: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const explicit = explicitCut?.trim();
  if (explicit) return explicit;
  if (env.NODE_ENV !== 'test') return undefined;
  const testBase = env.ELANOUS_TEST_RELEASE_CLI_FRESHNESS_BASE?.trim();
  return testBase || undefined;
}

export { isReleaseVersion } from './release-checklist-read-cli.js';

export const DEFAULT_PUBLIC_REPO = 'ElanvitalAI/elanous';

export interface RunResult { status: number | null; stdout: string; stderr: string }
export type Runner = (command: string, args: readonly string[], cwd: string, opts?: { env?: NodeJS.ProcessEnv; input?: string }) => RunResult;

/** Installers require explicit consent even in isolated local release verification. */
export function runReleaseInstaller(script: string, cwd: string, env: NodeJS.ProcessEnv, run: Runner): RunResult {
  return run('bash', ['-s', '--', '--yes', '--no-modify-path', '--no-setup'], cwd, { env, input: script });
}

/** A subprocess keeps the installed daemon's lifecycle out of the synchronous release runner. */
export function installedNexusFirstRun(binary: string, home: string, env: NodeJS.ProcessEnv, run: Runner,
  log: (line: string) => void, expectedVersion?: string, expectedCommit?: string): NexusFirstRunReceipt {
  const probe = run('bun', [join(import.meta.dir, '../../scripts/release-loop/nexus-first-run.ts'), '--binary', binary,
    ...(expectedVersion ? ['--expected-version', expectedVersion] : []),
    ...(expectedCommit ? ['--expected-commit', expectedCommit] : [])], home, { env });
  let receipt: NexusFirstRunReceipt;
  try { receipt = JSON.parse(probe.stdout.trim().split('\n').at(-1) ?? '') as NexusFirstRunReceipt; }
  catch { throw new Error(`nexus first-run receipt missing (rc=${probe.status})`); }
  const passed = probe.status === 0 && isNexusFirstRunPass(receipt);
  receipt.ok = passed;
  log(`A158 nexus health=${receipt.health}/ok=${receipt.healthOk} app=${receipt.app} test=${receipt.testUniverse} ownPID=${receipt.pid ?? 'none'} stopped=${receipt.ownPidStopped} ${passed ? 'PASS' : 'FAIL'}`);
  return receipt;
}

export const defaultRunner: Runner = (command, args, cwd, opts = {}) => {
  const r = spawnSync(command, [...args], {
    cwd, encoding: 'utf8', env: opts.env ?? process.env, input: opts.input, maxBuffer: 256 * 1024 * 1024,
    ...(command === 'git' && args[0] === 'push' ? { timeout: gitPushTimeoutMs() } : {}),
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.error ? String(r.error) : (r.stderr ?? '') };
};

export function isPrerelease(version: string): boolean { return version.includes('-'); }

export interface ReleaseManifest {
  version: string;
  tag: string;
  prerelease: boolean;
  publicRepo: string;
  sourceRef: string;
  sourceCommit: string;
  publicCommit: string;
  publicDir: string;
  distDir: string;
  files: Array<{ name: string; sha256: string; bytes: number }>;
  webUi: boolean;
  e2e: { ran: boolean; ok?: boolean; versionLine?: string; nexusFirstRun?: NexusFirstRunReceipt };
  notesDraft?: string;
  preparedAt: string;
}

function must(r: RunResult, what: string): string {
  if (r.status !== 0) throw new Error(`${what} 실패 rc=${r.status}: ${(r.stderr || r.stdout).trim().slice(0, 400)}`);
  return r.stdout.trim();
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** SHA256SUMS 의 모든 줄을 파일과 다시 대조한다 — 하나라도 다르면 이름을 댄다. */
export function verifyChecksums(dist: string): string[] {
  const bad: string[] = [];
  let count = 0;
  for (const line of readFileSync(join(dist, 'SHA256SUMS'), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64})\s+(\S+)$/.exec(line.trim());
    if (!m) { bad.push('invalid SHA256SUMS line'); continue; }
    count++;
    if (!existsSync(join(dist, m[2]!)) || sha256(join(dist, m[2]!)) !== m[1]) bad.push(m[2]!);
  }
  if (!count) bad.push('empty SHA256SUMS');
  return bad;
}

export interface PrepareOptions {
  version: string;
  source?: string;
  out?: string;
  notesFrom?: string;
  skipE2e?: boolean;
  publicRepo?: string;
  repoRoot?: string;
  log?: (line: string) => void;
}

/** 공개 한 판을 «로컬에서만» 만든다 — 산출 폴더에 `public/`(공개 저장소 작업 트리 · 새 커밋 1) · `dist/`(자산 넷) · `release.json`. */
/** RELEASE-PUBLIC-CLONE-STOP: the only clone failure that means «first release — start a new history». */
export const PUBLIC_REPO_ABSENT = /Repository not found|repository '[^']*' not found|remote: Not Found/iu;

export async function prepareRelease(opts: PrepareOptions, run: Runner = defaultRunner): Promise<ReleaseManifest> {
  const log = opts.log ?? ((l: string) => console.error(l));
  if (!isReleaseVersion(opts.version)) throw new Error(`버전 모양이 아니다: ${opts.version} (예: 0.1.1 · 0.2.0-rc.1)`);
  if (opts.skipE2e) throw new Error('A158 Nexus first-run verification is mandatory; --skip-e2e is not supported');
  const repoRoot = resolve(opts.repoRoot ?? join(import.meta.dir, '..', '..'));
  const publicRepo = opts.publicRepo ?? DEFAULT_PUBLIC_REPO;
  const sourceRef = opts.source ?? 'origin/main';
  const out = resolve(opts.out ?? mkdtempSync(join(tmpdir(), `elanous-release-${opts.version}-`)));
  if (existsSync(out) && readdirSync(out).length > 0) throw new Error(`산출 폴더가 비어 있지 않다: ${out}`);
  mkdirSync(out, { recursive: true });
  const tag = `v${opts.version}`;
  // 의존성은 «node_modules 의 실제 자리»에서 — 워크트리의 node_modules 는 대개 본 트리로의 링크라 `apps/pwa/node_modules` 가 거기만 있다.
  const modulesRoot = dirname(realpathSync(join(repoRoot, 'node_modules')));
  const sourceDir = join(out, 'source');
  const publicDir = join(out, 'public');
  const distDir = join(out, 'dist');

  // ① 원본을 «깨끗한» 분리 체크아웃으로 — 작업 트리의 커밋 안 된 변경이 공개본에 새지 않게.
  if (sourceRef.startsWith('origin/')) must(run('git', ['fetch', '-q', 'origin', sourceRef.slice('origin/'.length)], repoRoot), 'git fetch');
  must(run('git', ['worktree', 'add', '-q', '--detach', sourceDir, sourceRef], repoRoot), 'git worktree add');
  try {
    const sourceCommit = must(run('git', ['rev-parse', 'HEAD'], sourceDir), 'git rev-parse');
    const pkgVersion = (JSON.parse(readFileSync(join(sourceDir, 'package.json'), 'utf8')) as { version?: string }).version;
    if (pkgVersion !== opts.version) throw new Error(`package.json 버전 ${pkgVersion} ≠ ${opts.version} — 먼저 버전을 올리는 PR 을 착지하라(원천 = package.json 한 칸)`);
    symlinkSync(join(modulesRoot, 'node_modules'), join(sourceDir, 'node_modules'), 'dir');
    log(`① 원본 ${sourceRef} = ${sourceCommit.slice(0, 12)} · package.json ${pkgVersion}`);

    // ② 공개본 내보내기(유출 검사 포함 · 유출이 있으면 rc 1 → 멈춘다).
    const exported = run('bun', ['scripts/public-export.ts', '--out', join(out, 'export'), '--all'], sourceDir);
    if (exported.status !== 0) throw new Error(`공개본 내보내기(유출 검사) 실패 rc=${exported.status}: ${[exported.stdout, exported.stderr].filter(Boolean).join('\n').trim()}`);
    log('② 공개본 내보내기 · 유출 0');

    // ③ 공개 저장소 «이력 위에» 새 커밋 — 첫 판이면 새 저장소.
    const clone = run('git', ['clone', '-q', '--depth', '1', `https://github.com/${publicRepo}.git`, join(out, 'public-git')], out);
    renameSync(join(out, 'export'), publicDir);
    if (clone.status === 0 && existsSync(join(out, 'public-git', '.git'))) {
      renameSync(join(out, 'public-git', '.git'), join(publicDir, '.git'));
      rmSync(join(out, 'public-git'), { recursive: true, force: true });
    } else {
      // RELEASE-PUBLIC-CLONE-STOP (0.4.10 · 12-10): a DNS failure («Could not resolve host: github.com») was read as «no public repo
      // yet» and prepare went on with a NEW history over ElanvitalAI/elanous. Only a repository that really does not exist starts
      // one; any other clone failure (network · auth · TLS) stops here — the step-heal ladder re-runs prepare once the network is back.
      const why = (clone.stderr || clone.stdout || '').trim();
      if (!PUBLIC_REPO_ABSENT.test(why)) throw new Error(`공개 저장소 ${publicRepo} 를 읽지 못했다 — 새 이력으로 시작하지 않는다(망·인증을 고친 뒤 다시): ${why.slice(0, 300)}`);
      must(run('git', ['init', '-q', '-b', 'main'], publicDir), 'git init');
      must(run('git', ['remote', 'add', 'origin', `https://github.com/${publicRepo}.git`], publicDir), 'git remote add');
      log(`   (공개 저장소를 못 읽었다 — 새 이력으로 시작: ${(clone.stderr || '').trim().slice(0, 120)})`);
    }
    const name = must(run('git', ['config', 'user.name'], repoRoot), 'git config user.name');
    const email = must(run('git', ['config', 'user.email'], repoRoot), 'git config user.email');
    must(run('git', ['add', '-A'], publicDir), 'git add');
    must(run('git', ['-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit', '-q', '--allow-empty', '-m', `elanous ${tag}`], publicDir), 'git commit');
    const publicCommit = must(run('git', ['rev-parse', 'HEAD'], publicDir), 'git rev-parse');
    log(`③ 공개 커밋 ${publicCommit.slice(0, 12)} (${publicRepo} main 위${isPrerelease(opts.version) ? ` · 미리보기 — 공개 main 이 아니라 release/${opts.version} 가지 ⊕ 태그로 나간다` : ''})`);

    // ④ PWA 빌드 — ⛔ 빠뜨리면 «웹 화면 없는 판»(빌드 산출은 공개본에 안 실린다).
    symlinkSync(join(modulesRoot, 'node_modules'), join(publicDir, 'node_modules'), 'dir');
    const pwaModules = join(modulesRoot, 'apps', 'pwa', 'node_modules');
    if (existsSync(pwaModules) && existsSync(join(publicDir, 'apps', 'pwa'))) symlinkSync(pwaModules, join(publicDir, 'apps', 'pwa', 'node_modules'), 'dir');
    const pwa = run('bun', ['bin/elanous.mjs', 'nexus', 'build'], publicDir);
    const webUi = pwa.status === 0 && existsSync(join(publicDir, 'apps', 'pwa', 'out', 'index.html'));
    if (!webUi) throw new Error(`PWA 빌드 실패 — 웹 화면 없는 판은 내지 않는다: ${(pwa.stderr || pwa.stdout).trim().slice(-300)}`);
    log('④ PWA 빌드');

    // ⑤ 묶음 ⊕ 태그 대조 ⊕ 체크섬 재대조.
    const built = run('bun', [join(sourceDir, 'scripts', 'release-build.ts'), '--root', publicDir, '--out', distDir, '--tag', tag], out);
    const buildJson = JSON.parse(must(built, 'release-build')) as { files: ReleaseManifest['files'] };
    const bad = verifyChecksums(distDir);
    if (bad.length) throw new Error(`체크섬 불일치: ${bad.join(', ')}`);
    log(`⑤ 묶음 ${buildJson.files.map((f) => `${f.name} ${f.bytes}`).join(' · ')} · 체크섬 OK`);

    // ⑥ 로컬 끝까지 한 번 — 파이프 설치(file:// 릴리스) → --version → 제거.
    let e2e: ReleaseManifest['e2e'] = { ran: false };
    if (!opts.skipE2e) {
      const rel = join(out, 'e2e-release', 'latest');
      mkdirSync(rel, { recursive: true });
      const download = join(rel, 'download');
      mkdirSync(download);
      for (const f of readdirSync(distDir)) writeFileSync(join(download, f), readFileSync(join(distDir, f)));
      const home = join(out, 'e2e-home');
      const prefix = join(out, 'e2e-prefix');
      mkdirSync(home);
      const env = { ...firstRunEnvironment(home), ELANOUS_INSTALL_PREFIX: prefix, ELANOUS_RELEASE_BASE: `file://${join(out, 'e2e-release')}`, ELANOUS_INSTALL_SOURCE: '', ELANOUS_VERSION: '', SHELL: '/bin/zsh' };
      const install = runReleaseInstaller(readFileSync(join(distDir, 'install.sh'), 'utf8'), home, env, run);
      const version = run(join(prefix, 'bin', 'elanous'), ['--version'], home, { env });
      const versionLine = version.stdout.trim();
      const installed = parseInstalledVersionLine(versionLine);
      const versionOk = install.status === 0 && version.status === 0
        && installed?.version === opts.version && installed.commit === publicCommit;
      let nexusFirstRun: NexusFirstRunReceipt | undefined;
      try {
        if (versionOk) nexusFirstRun = installedNexusFirstRun(join(prefix, 'bin', 'elanous'), home, env, run, log, opts.version, publicCommit);
      } finally { run('bash', [join(publicDir, 'scripts', 'uninstall.sh')], home, { env }); }
      const ok = versionOk && nexusFirstRun?.ok === true;
      e2e = { ran: true, ok, versionLine, nexusFirstRun };
      if (!ok) {
        const stderrTail = install.stderr.trim().slice(-1_000) || '(empty)';
        const nexusError = nexusFirstRun && !nexusFirstRun.ok ? `A158 Nexus: ${nexusFirstRun.error ?? 'health/app/PID receipt failed'} · ` : '';
        const detail = `${nexusError}설치 rc=${install.status} · 설치 stderr tail «${stderrTail}» · --version «${versionLine}» (기대 ${opts.version} ${publicCommit.slice(0, 12)}…)`;
        log(`⑥ 로컬 끝까지 실패 — ${detail}`);
        throw new Error(`로컬 끝까지 실패 — ${detail}`);
      }
      log(`⑥ 로컬 끝까지: ${versionLine}`);
    }

    let notesDraft: string | undefined;
    if (opts.notesFrom) {
      const notes = run('bun', ['scripts/release-notes.ts', '--from', opts.notesFrom, '--to', sourceCommit], sourceDir);
      if (notes.status === 0) { notesDraft = join(out, 'notes-draft.md'); writeFileSync(notesDraft, notes.stdout); }
    }
    const manifest: ReleaseManifest = {
      version: opts.version, tag, prerelease: isPrerelease(opts.version), publicRepo, sourceRef, sourceCommit, publicCommit,
      publicDir, distDir, files: buildJson.files, webUi, e2e, ...(notesDraft ? { notesDraft } : {}), preparedAt: new Date().toISOString(),
    };
    writeFileSync(join(out, 'release.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    log(`✅ 준비 끝 — ${out}/release.json · 공개는 \`elanous release publish --dir ${out} --notes-file <본문> --yes\``);
    return manifest;
  } finally {
    run('git', ['worktree', 'remove', '--force', sourceDir], repoRoot);
  }
}

/** publish 가 «할 일»을 명령 목록으로 — `--yes` 없으면 이것만 보여 준다. */
export function planPublish(m: ReleaseManifest, notesFile: string): PublishStep[] {
  // ⛔ 설치기는 `SHA256SUMS` 로 받은 묶음을 확인한다 — 빠지면 그 판의 설치가 «전부» 실패한다.
  //    🩸 2026-09-25 v0.1.1 드라이런: release-build 의 `files` 에는 SHA256SUMS 가 없어(체크섬 대상 목록이라) «자산 4» 로 올릴 뻔했다.
  const assets = [...new Set([...m.files.map((f) => f.name), 'SHA256SUMS'])];
  return [
    // RELEASE-REHEARSAL-RC: a prerelease never moves public main — its export goes to release/<v> plus its tag (one atomic push).
    m.prerelease
      ? { what: `공개 저장소 ${m.publicRepo} release/${m.version} 가지 ⊕ 태그 ${m.tag} 푸시(${m.publicCommit.slice(0, 12)} · main 무접촉)`, command: 'git',
        args: ['push', '--atomic', 'origin', `${m.publicCommit}:refs/heads/release/${m.version}`, `${m.publicCommit}:refs/tags/${m.tag}`], cwd: m.publicDir }
      : { what: `공개 저장소 ${m.publicRepo} main 푸시(${m.publicCommit.slice(0, 12)})`, command: 'git', args: ['push', 'origin', 'HEAD:main'], cwd: m.publicDir },
    {
      what: `릴리스 ${m.tag}${m.prerelease ? ' (prerelease)' : ''} 생성 ⊕ 자산 ${assets.length}(${assets.join(' · ')})`,
      command: 'gh',
      args: ['release', 'create', m.tag, ...assets.map((name) => join(m.distDir, name)), '--repo', m.publicRepo, '--target', m.publicCommit,
        // RELEASE-REHEARSAL-RC: a prerelease is never Latest — the one-line installer keeps serving the last stable release.
        '--title', `elanous ${m.tag}${m.prerelease ? ' (pre-release)' : ''}`, '--notes-file', notesFile, ...(m.prerelease ? ['--prerelease', '--latest=false', '--verify-tag'] : [])],
      cwd: m.publicDir,
    },
  ];
}

export function readManifest(dir: string): ReleaseManifest {
  return JSON.parse(readFileSync(join(resolve(dir), 'release.json'), 'utf8')) as ReleaseManifest;
}

const COMMIT_SHA = /^[0-9a-f]{40}$/i;

export interface TagOptions { version: string; source: string; yes?: boolean; repoRoot?: string; log?: (line: string) => void }

/** 로컬과 origin 의 태그를 모두 대조한다. 주석 태그는 반드시 peel 해서 원본 커밋을 비교한다. */
function checkSourceTag(version: string, source: string, repoRoot: string, run: Runner): { tag: string; commit: string; local: boolean; remote: boolean } {
  if (!isReleaseVersion(version)) throw new Error(`버전 모양이 아니다: ${version}`);
  if (!COMMIT_SHA.test(source)) throw new Error(`원본 커밋 SHA가 아니다: ${source}`);
  const tag = `v${version}`;
  const commit = must(run('git', ['rev-parse', '--verify', `${source}^{commit}`], repoRoot), '원본 커밋 확인');
  if (commit !== source.toLowerCase()) throw new Error(`원본 커밋 불일치: ${source} ≠ ${commit}`);
  const localRef = `refs/tags/${tag}`;
  // `--quiet` 없이 없는 ref 를 물으면 git 은 1 이 아니라 128 을 낸다(📏 2026-09-27 · 0.2.2 소급 태깅이 여기서 멈췄다).
  const local = run('git', ['show-ref', '--verify', '--quiet', localRef], repoRoot);
  if (local.status !== 0 && local.status !== 1) must(local, `로컬 태그 ${tag} 조회`);
  if (local.status === 0) {
    const target = must(run('git', ['rev-parse', '--verify', `${localRef}^{commit}`], repoRoot), `로컬 태그 ${tag} 확인`);
    if (target !== commit) throw new Error(`태그 충돌: ${tag} 로컬 ${target} ≠ 원본 ${commit} — 덮지 않는다`);
  }
  const remote = must(run('git', ['ls-remote', '--tags', 'origin', localRef, `${localRef}^{}`], repoRoot), `origin 태그 ${tag} 조회`);
  const refs = new Map(remote.split('\n').filter(Boolean).map((line) => {
    const [hash, ref] = line.split(/\s+/);
    return [ref, hash];
  }));
  const target = refs.get(`${localRef}^{}`) ?? refs.get(localRef);
  if (target && target !== commit) throw new Error(`태그 충돌: ${tag} origin ${target} ≠ 원본 ${commit} — 덮지 않는다`);
  return { tag, commit, local: local.status === 0, remote: Boolean(target) };
}

function applySourceTag(version: string, source: string, repoRoot: string, run: Runner): void {
  const state = checkSourceTag(version, source, repoRoot, run);
  if (!state.local) must(run('git', ['tag', '-a', state.tag, state.commit, '-m', `elanous ${state.tag}`], repoRoot), `내부 태그 ${state.tag} 생성`);
  if (!state.remote) must(run('git', ['push', 'origin', `refs/tags/${state.tag}:refs/tags/${state.tag}`], repoRoot), `내부 태그 ${state.tag} push`);
  debug.log('release.publish', 'tagged', { version, commit: state.commit });
}

/** 이미 발행한 판의 내부 기준점을 소급 태깅한다. --yes 없으면 저장소를 읽거나 쓰지 않는다. */
export async function tagRelease(opts: TagOptions, run: Runner = defaultRunner): Promise<{ tagged: boolean }> {
  const log = opts.log ?? ((line: string) => console.log(line));
  if (!isReleaseVersion(opts.version)) throw new Error(`버전 모양이 아니다: ${opts.version}`);
  if (!COMMIT_SHA.test(opts.source)) throw new Error(`원본 커밋 SHA가 아니다: ${opts.source}`);
  log(`${opts.yes ? '▶' : '·'} 내부 태그 v${opts.version} → ${opts.source} (origin push${opts.yes ? '' : ' 예정'})`);
  if (!opts.yes) return { tagged: false };
  applySourceTag(opts.version, opts.source, resolve(opts.repoRoot ?? join(import.meta.dir, '..', '..')), run);
  return { tagged: true };
}

export async function publishRelease(opts: { dir: string; notesFile: string; yes?: boolean; repoRoot?: string; instanceRoot?: string; ledgerRoot?: string; desktopSigning?: Partial<Omit<SigningOptions, 'dmgPath'>>; runId?: string; runLedgerRoot?: string; receiptPath?: string; log?: (l: string) => void }, run: Runner = defaultRunner): Promise<{ published: boolean; steps: PublishStep[]; dmgReceipt?: DesktopDmgReceipt }> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const m = readManifest(opts.dir);
  if (!existsSync(opts.notesFile)) throw new Error(`릴리스 본문 파일이 없다: ${opts.notesFile} (초안: ${m.notesDraft ?? 'release notes --from <ref>'})`);
  if (m.e2e.ran && !m.e2e.ok) throw new Error('prepare 의 로컬 끝까지가 실패한 판이다 — 공개하지 않는다');
  const bad = verifyChecksums(m.distDir);
  if (bad.length) throw new Error(`준비 뒤 자산이 바뀌었다: ${bad.join(', ')}`);
  const existing = run('gh', ['release', 'view', m.tag, '--repo', m.publicRepo], m.publicDir);
  if (existing.status === 0) throw new Error(`이미 있는 릴리스다: ${m.tag} — 버전을 올려 다시 prepare 하라(같은 태그를 덮지 않는다)`);
  const steps = planPublish(m, resolve(opts.notesFile));
  for (const s of steps) log(`${opts.yes ? '▶' : '·'} ${s.what}\n    ${s.command} ${s.args.join(' ')}`);
  if (!opts.yes) { log('⛔ 보기만 했다 — 공개는 되돌릴 수 없다. 실행하려면 --yes'); return { published: false, steps }; }
  const stagedDmg = findStagedDesktopDmg(m.distDir);
  const dmgReceipt = stagedDmg
    ? signAndNotarizeDesktopDmgWithReceipt(
      resolveDesktopSigningOptions(stagedDmg, opts.desktopSigning),
      (file, args, input) => run(file, args, m.publicDir, { input }),
    )
    : undefined;
  const repoRoot = resolve(opts.repoRoot ?? join(import.meta.dir, '..', '..'));
  checkSourceTag(m.version, m.sourceCommit, repoRoot, run);
  // Capture the bytes being uploaded, after any desktop signing.
  const traceFiles = [...new Set([...m.files.map(f => f.name), 'SHA256SUMS'])].map(name => ({ name, sha256: fileDigest(join(m.distDir, name)) }));
  for (const s of steps) must(run(s.command, s.args, s.cwd), s.what);
  applySourceTag(m.version, m.sourceCommit, repoRoot, run);
  // 판 기록은 이 우주 ⊕ 기계 단위 릴리스 원장(`releaseLedgerRoot()` · 다음 판 gate 가 기준선으로 읽는 자리) 두 곳에 남긴다.
  // 공개는 이미 끝났으니 한 자리가 실패해도 다른 자리는 쓰고, 실패는 숨기지 않고 알린다(되돌릴 수 없는 단계 뒤라 던지지 않는다).
  const publishedAt = new Date().toISOString();
  const fileTrace = { sourceCommit: m.sourceCommit, server: `github.com/${m.publicRepo}`, checks: { checksums: 'passed' as const, e2e: m.e2e }, files: traceFiles };
  const body = `${JSON.stringify({ ...m, fileTrace, ...(dmgReceipt ? { desktopDmgReceipt: dmgReceipt } : {}), publishedAt }, null, 2)}\n`;
  // 설정 디렉터리를 명시로 바꿔 끼운 경우(시험·`--config-dir`)는 그 우주만 — 다른 원장으로 넘지 않는다(gate 의 `releaseLedgerRoot` 와 같은 규칙).
  const roots = getElanousConfigDirOverride() ? [effectiveInstanceRoot()]
    : [...new Set([opts.instanceRoot ?? effectiveInstanceRoot(), opts.ledgerRoot ?? releaseLedgerRoot()])];
  for (const root of roots) {
    const record = join(root, 'release', m.version, 'release.json');
    try {
      mkdirSync(dirname(record), { recursive: true });
      const temp = `${record}.${process.pid}.tmp`;
      writeFileSync(temp, body, { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, record);
    } catch (error) {
      log(`⚠ 판 기록을 못 남겼다: ${record} — ${error instanceof Error ? error.message : String(error)} (공개는 끝났다 · 다음 판 gate 는 기준선을 다시 스윕한다)`);
    }
  }
  if (dmgReceipt) {
    const receiptPath = opts.receiptPath ?? process.env.ELANOUS_RELEASE_STEP_RECEIPT;
    if (receiptPath) {
      mkdirSync(dirname(receiptPath), { recursive: true });
      const temp = `${receiptPath}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ desktopSignNotarize: dmgReceipt })}\n`, { mode: 0o600 });
      renameSync(temp, receiptPath);
    }
    if (opts.runId) {
      appendRunLedgerEntry(
        desktopSignNotarizeRunStep({ runId: opts.runId, timestamp: publishedAt, receipt: dmgReceipt }),
        opts.runLedgerRoot,
      );
    }
  }
  log(`✅ 공개: https://github.com/${m.publicRepo}/releases/tag/${m.tag} — 이어서 \`elanous release verify --version ${m.version}\``);
  return { published: true, steps, ...(dmgReceipt ? { dmgReceipt } : {}) };
}

function isReleaseGraphNode(nodeId: 'publish' | 'verify'): boolean {
  if (!process.env.ELANOUS_GRAPH_CONTEXT) return false;
  const context = readGraphContext();
  return context.graphId === releaseLoopGraphId && context.nodeId === nodeId;
}

export type NpmPublisher = (context: NpmPublishContext) => Promise<NpmPublishResult>;
export interface ManualPublishResult {
  published: boolean;
  steps: PublishStep[];
  npmResult?: NpmPublishResult;
}

/** The manual lane reuses the graph's npm publisher after the GitHub release succeeds. */
export async function publishManualRelease(
  opts: { dir: string; notesFile: string; yes?: boolean; repoRoot?: string; instanceRoot?: string; ledgerRoot?: string; log?: (line: string) => void },
  run: Runner = defaultRunner,
  publishNpm: NpmPublisher = runNpmPublish,
): Promise<ManualPublishResult> {
  const release = await publishRelease(opts, run);
  if (!release.published) return release;

  const manifest = readManifest(opts.dir);
  const npmResult = await publishNpm({
    // Keep the shared publisher's registry propagation window (40 minutes by default).
    input: { version: manifest.version },
    outputs: {
      prepare: { candidate: join(manifest.distDir, 'elanous.tgz') },
      publish: { outcome: 'ok' },
    },
  });
  const success = npmResult.outcome === 'ok' && npmResult.npm !== 'staged-not-visible' && Boolean(npmResult.npm);
  const summary = npmResult.summary.replace(/\s+/g, ' ').trim().slice(0, 500);
  const diagnostic = npmResult.diagnostic?.replace(/\s+/g, ' ').trim().slice(0, 500);
  (opts.log ?? console.log)(`${success ? '✅' : '⛔'} npm ${manifest.version}: ${summary}${diagnostic ? ` · ${diagnostic}` : ''}`);
  return { ...release, npmResult };
}

export function manualPublishSucceeded(result: ManualPublishResult): boolean {
  return !result.published || (result.npmResult?.outcome === 'ok'
    && result.npmResult.npm !== undefined
    && result.npmResult.npm !== 'staged-not-visible');
}

// ── yank(릴리스 내리기 · CEO 09-26 승인 · 로드맵 #2) ─────────────────────────────────────────
// 지우지 않고 «내린다»: 대상 판을 pre-release 로 강등 ⊕ Latest 해제 ⊕ 제목에 (yanked) → 직전 안정 판에 Latest.
// 그러면 `latest/download/install.sh` 가 직전 판을 준다. 자산은 남는다 — 판을 고정한 사용자(`ELANOUS_VERSION=`)도
// 받을 수 있고 `--undo` 로 되돌린다. (gemini-cli 의 `release-rollback` 과 같은 자리 · 참조 04 `~/source/ref`)

export function listReleases(repo: string, run: Runner, cwd: string): ReleaseInfo[] {
  return JSON.parse(must(run('gh', ['release', 'list', '--repo', repo, '--limit', '50', '--json', 'tagName,isPrerelease,isDraft,isLatest,publishedAt'], cwd), `릴리스 목록 ${repo}`)) as ReleaseInfo[];
}

/** `latest/download/install.sh` 가 지금 어느 판으로 가나(리다이렉트 Location) — 못 읽으면 null. */
export function latestInstallerTag(repo: string, run: Runner, cwd: string): string | null {
  const r = run('curl', ['-sI', `https://github.com/${repo}/releases/latest/download/install.sh`], cwd);
  return /\/releases\/download\/(v[^/\s]+)\//i.exec(r.stdout)?.[1] ?? null;
}

/** 📏 09-26 실측: API 의 Latest 는 즉시 · 다운로드 리다이렉트(`latest/download/…`)는 약 100~120초 늦게 따라온다(CDN).
 *  그래서 실행 뒤 «설치기가 실제로 주는 판»이 기대한 판이 될 때까지 잰다 — API 만 보고 ✅ 를 내면 거짓이다(첫 실물에서 그랬다). */
export const YANK_PROPAGATION_TIMEOUT_MS = 240_000;
export const YANK_PROPAGATION_POLL_MS = 10_000;

export async function yankRelease(opts: { version: string; publicRepo?: string; yes?: boolean; undo?: boolean; log?: (l: string) => void; sleep?: (ms: number) => Promise<void>; timeoutMs?: number; pollMs?: number }, run: Runner = defaultRunner): Promise<{ applied: boolean; latestNow: string | null; propagated?: boolean; waitedMs?: number }> {
  const log = opts.log ?? ((l: string) => console.log(l));
  if (!isReleaseVersion(opts.version)) throw new Error(`버전 모양이 아니다: ${opts.version}`);
  const repo = opts.publicRepo ?? DEFAULT_PUBLIC_REPO;
  const tag = `v${opts.version}`;
  const cwd = tmpdir();
  const steps = planYank(listReleases(repo, run, cwd), tag, repo, opts.undo);
  for (const s of steps) log(`${opts.yes ? '▶' : '·'} ${s.what}
    ${s.command} ${s.args.join(' ')}`);
  if (!opts.yes) { log(`⛔ 보기만 했다 — 실행하려면 --yes (되돌리기: elanous release yank --version ${opts.version} --undo --yes)`); return { applied: false, latestNow: null }; }
  for (const s of steps) must(run(s.command, s.args, cwd), s.what);
  // 기대 = 되돌림이면 그 판 · 내림이면 Latest 를 받은 직전 판(두 번째 단계의 대상).
  const expected = opts.undo ? tag : steps[1]!.args[2]!;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs ?? YANK_PROPAGATION_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? YANK_PROPAGATION_POLL_MS;
  let waited = 0;
  let latestNow = latestInstallerTag(repo, run, cwd);
  while (latestNow !== expected && waited < timeoutMs) {
    await sleep(pollMs);
    waited += pollMs;
    latestNow = latestInstallerTag(repo, run, cwd);
  }
  const propagated = latestNow === expected;
  debug.log('release.yank', opts.undo ? 'undone' : 'yanked', { tag, repo, expected, latestNow, propagated, waitedMs: waited });
  if (propagated) log(`✅ ${opts.undo ? '되돌림' : '내림'}: ${tag} · latest/download/install.sh → ${latestNow} (${Math.round(waited / 1000)}초 뒤 반영)`);
  else { log(`⚠️ ${opts.undo ? '되돌림' : '내림'}은 적용했지만 설치기가 아직 ${latestNow ?? '못 읽음'} 을 준다(기대 ${expected} · ${Math.round(waited / 1000)}초 기다림 · CDN 캐시) — 잠시 뒤 다시 확인: curl -sI https://github.com/${repo}/releases/latest/download/install.sh`); process.exitCode = 2; }
  return { applied: true, latestNow, propagated, waitedMs: waited };
}

/** 공개 주소로 끝까지 — 깨끗한 임시 홈에서 설치 → --version → self-update → 제거. */
/** 상태 왕복 — 설치본이 «쓰고 다른 프로세스에서 다시 읽나»(자격 불요). `--version` 은 일을 하는 증거가 아니다.
 *  ① 기억: `memory add`(stdin 본문에 nonce) → 새 프로세스 `memory search <nonce>` 가 찾는가.
 *  ② 로그(sqlite): `setup --non-interactive` 가 남기는 행 — 검증 시작 «뒤»의 행이 `logs --json` 으로 읽히는가(카테고리에 기대지 않는다).
 *  📏 09-25: 기억은 베어 ubuntu:24.04 ⊕ 이 맥 빈 HOME 둘 다 ok. 로그는 «데몬이 한 번 떠야» 스토어가 생긴다 — 빈 HOME 에선
 *  스토어가 없어(`registeredStores:0`) 원리상 못 잰다 ⇒ `no-store`(실패도 통과도 아님 · 판정에서 뺀다). 데몬은 LLM 자격이
 *  없으면 기동을 거부하므로, 로그·세션·미션 스토어 왕복은 자격을 넣는 베어 컨테이너 검증의 몫(버전 매뉴얼).
 *  미션 스토어·세션 기록은 LLM 이 있어야 생겨 여기서 «안 잰다». */
export type LogRoundTrip = 'ok' | 'fail' | 'no-store';

export function stateRoundTrip(elanous: string, home: string, env: NodeJS.ProcessEnv, run: Runner, startedAtMs: number, nonce = `verify${startedAtMs}`): { memory: boolean; logs: LogRoundTrip } {
  const add = run(elanous, ['memory', 'add', 'reference', `release-verify-${nonce}`, 'release verify probe'], home, { env, input: `release verify nonce ${nonce}\n` });
  const search = run(elanous, ['memory', 'search', nonce], home, { env });
  const memory = add.status === 0 && search.status === 0 && search.stdout.includes(nonce);
  run(elanous, ['setup', '--non-interactive'], home, { env });
  const read = run(elanous, ['logs', '--limit', '20', '--json'], home, { env });
  const rows = read.stdout.split('\n').flatMap((line) => {
    try { const row = JSON.parse(line) as { ts_ms?: unknown }; return typeof row.ts_ms === 'number' ? [row.ts_ms] : []; } catch { return []; }
  });
  if (rows.some((ts) => ts >= startedAtMs)) return { memory, logs: 'ok' };
  return { memory, logs: /"registeredStores":0\b/.test(`${read.stdout}${read.stderr}`) ? 'no-store' : 'fail' };
}

/** 공개 판의 노트가 문서 사이트에 있나 — 🅕 제보(09-27): 0.2.2 노트가 GitHub 릴리스에만 있고 docs 에 없었다(#21137 이 뒤에 옮김).
 *  `publish` 는 아무 경로의 본문 파일을 받으므로 원본(`release/public/내부 문서 `<판>``)·사이트 배포를 빼먹어도 모른다 ⇒ verify 가 사이트를 잰다.
 *  정식 판만(`-rc.N` 같은 선행 판은 노트 페이지를 두지 않는다). */
export const DOCS_SITE = 'https://docs.elanous.ai';
export function releaseNotesPageUrl(version: string): string | null {
  if (version.includes('-')) return null;
  return `${DOCS_SITE}/releases/${version.replace(/\./g, '-')}/`;
}
export type NotesPage = 'ok' | 'missing' | 'not-required' | 'deferred';

/** RELEASE-TAIL-VERIFY-NOTES: receipt emitted by the release-graph `docs` step so `verify` can distinguish
 *  an intentionally not-yet-landed release note page from a failed/broken docs deployment (local or remote pagesHost). */
export interface VerifyDocsResult {
  version: string;
  pagesHost: string;
  rc: number;
  notesSourcePresent: boolean;
  pagesRegistered: boolean;
}

const VERIFY_RAIL_ACTOR_RE = /^[A-Za-z][A-Za-z0-9._:/@-]{0,79}$/u;
export const DEFAULT_VERIFY_RAIL_ACTOR = 'RELEASE-VERIFY';

/**
 * RELEASE-TAIL-VERIFY-NOTES: `verifyRelease()` runs `self-update --json` inside an isolated empty HOME
 * (non-TTY, `ELANOUS_*` stripped by `firstRunEnvironment`). Without an explicit rail actor, RAIL-ACTOR-LEDGER
 * refuses `self-update` with exit code 2. Keep the base first-run env clean (no state/XDG leakage) and attach
 * `ELANOUS_ACTOR` + `ELANOUS_WHY` ONLY to the isolated `self-update` invocation.
 */
export function verifySelfUpdateEnv(
  baseEnv: NodeJS.ProcessEnv,
  version: string | undefined,
  callerEnv: Readonly<Record<string, string | undefined>> = process.env,
): NodeJS.ProcessEnv {
  let actor = DEFAULT_VERIFY_RAIL_ACTOR;
  for (const key of ['ELANOUS_ACTOR', 'ELANOUS_TRACK', 'ELANOUS_SEAT'] as const) {
    const value = callerEnv[key]?.trim();
    if (value && VERIFY_RAIL_ACTOR_RE.test(value)) {
      actor = value;
      break;
    }
  }
  return {
    ...baseEnv,
    ELANOUS_ACTOR: actor,
    ELANOUS_WHY: `release verify ${version ?? 'latest'}`,
  };
}

/** Fail-closed parser for the release-graph `docs` step receipt (`docs-result.json`). */
export function readVerifyDocsResult(path: string | undefined): VerifyDocsResult | null {
  if (!path) return null;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    if (
      typeof raw.version !== 'string' ||
      typeof raw.pagesHost !== 'string' ||
      typeof raw.rc !== 'number' ||
      !Number.isInteger(raw.rc) ||
      typeof raw.notesSourcePresent !== 'boolean' ||
      typeof raw.pagesRegistered !== 'boolean'
    ) return null;
    return {
      version: raw.version,
      pagesHost: raw.pagesHost,
      rc: raw.rc,
      notesSourcePresent: raw.notesSourcePresent,
      pagesRegistered: raw.pagesRegistered,
    };
  } catch {
    return null;
  }
}

export function checkReleaseNotesPage(
  version: string | undefined,
  run: Runner,
  cwd: string,
  docsResult?: VerifyDocsResult | null,
): { notesPage: NotesPage; url: string | null; detail?: string } {
  const url = version ? releaseNotesPageUrl(version) : null;
  if (!url) return { notesPage: 'not-required', url };
  const r = run('curl', ['-sL', '-o', '/dev/null', '-w', '%{http_code}', url], cwd);
  if (r.status === 0 && r.stdout.trim() === '200') return { notesPage: 'ok', url };
  if (
    docsResult &&
    docsResult.version === version &&
    docsResult.rc === 0 &&
    (!docsResult.notesSourcePresent || !docsResult.pagesRegistered)
  ) {
    const missingParts = [
      ...(!docsResult.notesSourcePresent ? [`release/public/docs/releases/${version}.md`] : []),
      ...(!docsResult.pagesRegistered ? ['website/pages.json'] : []),
    ].join(' · ');
    return {
      notesPage: 'deferred',
      url,
      detail: `docs rc=0 (${docsResult.pagesHost}) · 원본 미착지(${missingParts})`,
    };
  }
  return {
    notesPage: 'missing',
    url,
    ...(docsResult && docsResult.version === version
      ? { detail: docsResult.rc !== 0 ? `docs rc=${docsResult.rc} (${docsResult.pagesHost})` : `docs rc=0 (${docsResult.pagesHost}) · 원본 등록됨에도 라이브 404` }
      : {}),
  };
}

export async function verifyRelease(
  opts: { version?: string; publicRepo?: string; docsResultPath?: string; docsResult?: VerifyDocsResult | null; requireNpmPublished?: boolean; deferNotesCheck?: boolean; log?: (l: string) => void;
    /** The installed version as soon as it is read — kept by the caller even if a later probe throws. */
    onInstalledVersion?: (version: string | null) => void },
  run: Runner = defaultRunner,
): Promise<{ ok: boolean; error?: string; versionLine: string; installerUrl: string; steps?: { install: number | null; selfUpdate: number | null; uninstall: number | null; daemonStop: number | null }; state?: { memory: boolean; logs: LogRoundTrip }; notesPage?: NotesPage; notesDetail?: string; daemonStopped?: boolean; nexusFirstRun?: NexusFirstRunReceipt }> {
  const log = opts.log ?? ((l: string) => console.log(l));
  if (opts.version !== undefined && !isReleaseVersion(opts.version)) throw new Error(`버전 모양이 아니다: ${opts.version}`);
  if (opts.requireNpmPublished) {
    if (!opts.version) throw new Error('An explicit version is required to verify npm publication');
    const npm = run('npm', ['view', `elanous@${opts.version}`, 'version'], process.cwd());
    if (npm.status !== 0 || npm.stdout.trim() !== opts.version)
      throw new Error(`npm elanous@${opts.version} is not visible in the registry (rc=${npm.status}; observed=${npm.status === 0 ? npm.stdout.trim() || 'empty' : 'unavailable'})`);
  }
  const repo = opts.publicRepo ?? DEFAULT_PUBLIC_REPO;
  const installerUrl = `https://github.com/${repo}/releases/${opts.version ? `download/v${opts.version}` : 'latest/download'}/install.sh`;
  const root = mkdtempSync(join(tmpdir(), 'elanous-release-verify-'));
  const home = join(root, 'home');
  const prefix = join(root, 'prefix');
  const binary = join(prefix, 'bin', 'elanous');
  let daemonStopAttempted = false;
  let isolatedEnv: NodeJS.ProcessEnv | undefined;
  const startedAtMs = Date.now();
  try {
    mkdirSync(home);
    // 검증은 «빈 HOME» 에서만 쓴다 — 물려받은 ELANOUS_*(STATE_DIR 등)·XDG_* 가 있으면 상태 왕복이 운영 저장소에 쓴다.
    const env = envLiteral({ ...firstRunEnvironment(home), ELANOUS_INSTALL_PREFIX: prefix, ELANOUS_INSTALL_SOURCE: '', ELANOUS_VERSION: opts.version ?? '', SHELL: process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash' });
    isolatedEnv = env;
    const script = must(run('curl', ['-fsSL', installerUrl], home), `설치기 받기 ${installerUrl}`);
    const install = runReleaseInstaller(script, home, env, run);
    const versionProbe = run(binary, ['--version'], home, { env });
    const versionLine = versionProbe.stdout.trim();
    const installed = parseInstalledVersionLine(versionLine);
    opts.onInstalledVersion?.(installed?.version ?? null);
    const nexusFirstRun = installedNexusFirstRun(binary, home, env, run, log, opts.version);
    const state = stateRoundTrip(binary, home, env, run, startedAtMs);
    const updateEnv = verifySelfUpdateEnv(env, opts.version);
    const update = run(binary, ['self-update', '--json'], home, { env: updateEnv });
    const daemonStop = run(binary, ['nexus', '--stop'], home, { env });
    daemonStopAttempted = true;
    let daemonStatus = run(binary, ['nexus', '--status'], home, { env });
    for (let attempt = 0; attempt < 49 && !/status\s+not running\b/.test(daemonStatus.stdout); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      daemonStatus = run(binary, ['nexus', '--status'], home, { env });
    }
    const daemonStopped = daemonStop.status === 0 && daemonStatus.status === 0 && /status\s+not running\b/.test(daemonStatus.stdout);
    const uninstall = existsSync(join(prefix, 'current', 'node_modules', 'elanous', 'scripts', 'uninstall.sh'))
      ? run('bash', [join(prefix, 'current', 'node_modules', 'elanous', 'scripts', 'uninstall.sh')], home, { env })
      : { status: null, stdout: '', stderr: 'uninstall.sh 없음' };
    const docsResult = opts.docsResult !== undefined ? opts.docsResult : readVerifyDocsResult(opts.docsResultPath);
    const notes = opts.deferNotesCheck
      ? { notesPage: 'deferred' as const, url: opts.version ? releaseNotesPageUrl(opts.version) : null, detail: '별도 docs 배포 후 검증 예정' }
      : checkReleaseNotesPage(opts.version, run, home, docsResult);
    const ok = install.status === 0 && nexusFirstRun.ok && (versionProbe.status === 0 && installed !== null && (!opts.version || installed.version === opts.version)) && update.status === 0 && daemonStopped && state.memory && state.logs !== 'fail' && notes.notesPage !== 'missing';
    const notesSummary = notes.notesPage === 'ok'
      ? 'ok'
      : notes.notesPage === 'deferred'
        ? `보류(${notes.detail ?? 'docs rc=0'}) — ${notes.url}`
        : notes.notesPage === 'missing'
          ? `없음${notes.detail ? `(${notes.detail})` : ''} — release/public/docs/releases/${opts.version}.md ⊕ website/pages.json ⊕ \`bun website/scripts/deploy-pages.ts\` (${notes.url})`
          : '해당 없음';
    log(`${ok ? '✅' : '⛔'} ${installerUrl}\n  설치 rc=${install.status} · --version «${versionLine}» · 기억 왕복 ${state.memory ? 'ok' : 'FAIL'} · 로그 왕복 ${state.logs === 'ok' ? 'ok' : state.logs === 'fail' ? 'FAIL' : '안 잼(스토어 없음 — 데몬이 한 번 떠야 생긴다)'} · self-update rc=${update.status} · NEXUS 종료 ${daemonStop.status}/${daemonStatus.status} «${daemonStopped ? 'not running' : daemonStatus.stdout.trim().slice(-240)}» · 제거 rc=${uninstall.status} · 노트 페이지 ${notesSummary}`);
    return { ok, ...(!nexusFirstRun.ok ? { error: `A158 Nexus first-run failed: ${nexusFirstRun.error ?? `health=${nexusFirstRun.health}/app=${nexusFirstRun.app}/ownPIDStopped=${nexusFirstRun.ownPidStopped}`}` } : {}),
      versionLine, installerUrl, steps: { install: install.status, selfUpdate: update.status, uninstall: uninstall.status, daemonStop: daemonStop.status }, state, notesPage: notes.notesPage, ...(notes.detail ? { notesDetail: notes.detail } : {}), daemonStopped, nexusFirstRun };
  } finally {
    if (!daemonStopAttempted && existsSync(binary)) {
      try { run(binary, ['nexus', '--stop'], home, { env: isolatedEnv }); }
      catch { /* Preserve the primary verification error while making a best-effort isolated cleanup. */ }
    }
    rmSync(root, { recursive: true, force: true });
  }
}

/** `--json` — 사람 줄은 stderr, stdout 엔 결과 한 줄(그래프 간선이 파이프로 읽는다 · 🅣 T-R 요청). */
async function jsonAction<T>(json: boolean | undefined, body: (log: (l: string) => void) => Promise<T>, ok: (r: T) => boolean): Promise<void> {
  const log = json ? (l: string) => console.error(l) : (l: string) => console.log(l);
  try {
    const r = await body(log);
    if (json) process.stdout.write(`${JSON.stringify({ ok: ok(r), ...(r as object) })}\n`);
    if (!ok(r) && !process.exitCode) process.exitCode = 1;
  } catch (e) {
    const frozen = e instanceof LandingFrozenError ? { reason: 'frozen' as const } : {};
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, ...frozen, error: (e as Error).message })}\n`);
    else console.error(`⛔ ${(e as Error).message}`);
    process.exitCode = 1;
  }
}

function warnChecklistTargetPaths(input: { title: string; evidence?: string; refs?: readonly string[]; dispatchKind?: ChecklistDispatchKind }, strict = false): void {
  const cwd = process.cwd();
  const objectTypeAtMain = (path: string): 'blob' | 'tree' | 'commit' | 'blocked-blob' | 'blocked-gitlink' | 'unavailable' | null => {
    if (path.startsWith('/') || path.split('/').includes('..')) return null;
    const segments = path.split('/');
    for (let length = 1; length < segments.length; length++) {
      const ancestor = segments.slice(0, length).join('/');
      const lookup = spawnSync('git', ['cat-file', '-t', `origin/main:${ancestor}`], { cwd, timeout: 5_000, encoding: 'utf8' });
      if (lookup.status === 0) {
        if (lookup.stdout.trim() === 'blob') return 'blocked-blob';
        if (lookup.stdout.trim() === 'commit') return 'blocked-gitlink';
        if (lookup.stdout.trim() !== 'tree') return 'unavailable';
        continue;
      }
      const missing = spawnSync('git', ['ls-tree', 'origin/main', '--', ancestor], { cwd, timeout: 5_000, encoding: 'utf8' });
      return missing.status === 0 && missing.stdout.trim() === '' ? null : 'unavailable';
    }
    const result = spawnSync('git', ['cat-file', '-t', `origin/main:${path}`], { cwd, timeout: 5_000, encoding: 'utf8' });
    const type = result.status === 0 ? result.stdout.trim() : '';
    if (type === 'blob' || type === 'tree' || type === 'commit') return type;
    if (result.status === 0) return 'unavailable';
    // cat-file also fails for a genuinely new path. ls-tree distinguishes that
    // from a missing ref or another Git read failure before --strict accepts 신설:.
    const probe = spawnSync('git', ['ls-tree', 'origin/main', '--', path], { cwd, timeout: 5_000, encoding: 'utf8' });
    return probe.status === 0 && probe.stdout.trim() === '' ? null : 'unavailable';
  };
  const existsAtMain = (path: string): boolean => objectTypeAtMain(path) === 'blob';
  const mergedPrFiles = (number: number): string[] => {
    const result = spawnSync('gh', ['pr', 'view', String(number), '--json', 'state,files'], { cwd, encoding: 'utf8', timeout: 10_000 });
    if (result.status !== 0) return [];
    try {
      const pr = JSON.parse(result.stdout) as { state?: string; files?: Array<{ path?: string }> };
      return pr.state === 'MERGED' ? (pr.files ?? []).map((file) => file.path).filter((path): path is string => typeof path === 'string') : [];
    } catch { return []; }
  };
  const report = inspectChecklistTargetPaths(input, { existsAtMain, objectTypeAtMain, mergedPrFiles });
  if (strict && report.warnings.length) throw new CliUserError(`칸 대상 경로/완료 경계 검사: ${report.warnings.join(' · ')}`, '문면을 고치거나 --strict 없이 경고로 저장한다');
  for (const warning of report.warnings) {
    console.error(`⚠ 대상 경로: ${warning}${report.candidates.length ? ` · 후보: ${report.candidates.join(' · ')}` : ''}`);
    debug.log('release.checklist', 'target-path-warning', { warning, candidates: report.candidates });
  }
}

export interface LandedButYellowDeps {
  run?: Runner;
  /** Async gh for the merged-PR windows; wins over `run` (tests inject delay). */
  runAsync?: MergedPrRunner;
  /** logs.db sink for the stage timings; the default registers only on the real (uninjected) gh path. */
  registerLogSink?: () => Promise<unknown>;
  checklist?: typeof listChecklist;
  now?: () => Date;
  evidenceAdd?: typeof features.evidenceAdd;
  schedules?: typeof features.readSchedules;
  released?: typeof features.releasedVersion;
  /** Isolated cache location for tests; production defaults to the installation release ledger. */
  mergedPrCacheFile?: () => string;
}

/** A spawn failure (gh missing from PATH) resolves `status: null` with the error text — the shape the sync runner gave. */
const defaultMergedPrRunner: MergedPrRunner = (command, args, cwd, timeoutMs) => new Promise((resolve) => {
  const out: Buffer[] = [], err: Buffer[] = [];
  const failed = (error: unknown) => resolve({ status: null, stdout: Buffer.concat(out).toString('utf8'), stderr: String(error) });
  let child: ReturnType<typeof spawn>;
  let timedOut = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let killTimeout: ReturnType<typeof setTimeout> | undefined;
  try { child = spawn(command, [...args], { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { failed(error); return; }
  if (timeoutMs !== undefined) timeout = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    // The caller has already reached its explicit limit. Give gh a short cleanup window, then
    // force-close it so an ignoring child cannot keep the CLI alive for the former 5s grace.
    killTimeout = setTimeout(() => child.kill('SIGKILL'), 100);
  }, timeoutMs);
  child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
  child.stderr?.on('data', (chunk: Buffer) => err.push(chunk));
  child.on('error', failed);
  child.on('close', (code) => {
    if (timeout !== undefined) clearTimeout(timeout);
    if (killTimeout !== undefined) clearTimeout(killTimeout);
    resolve({ status: code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), ...(timedOut ? { timedOut: true } : {}) });
  });
});

function printLandedRows(rows: ReturnType<typeof landedButYellow>, items: ReturnType<typeof listChecklist>['items']): void {
  const updatedAtById = new Map(items.map((item) => [item.id, item.updatedAt]));
  const date = (iso: string) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
    const part = (name: string) => parts.find((entry) => entry.type === name)?.value;
    return `${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
  };
  for (const row of rows) {
    const icon = row.status === 'yellow' ? '🟡' : '🔴';
    console.log(`${row.id} ${row.owner ?? '-'} ${icon} ← ${row.prs.map((pr, i) => `#${pr.number} «${pr.title}» (${date(pr.mergedAt)} · 근거에 ${row.alreadyInEvidence[i] ? '있음' : '없음'}${pr.mergedAt > (updatedAtById.get(row.id) ?? '') ? ' · 칸보다 새것' : ''})`).join(' · ')}`);
  }
  console.log(`${rows.length}칸 · 그중 근거에 없는 PR 이 있는 칸 ${rows.filter((row) => row.alreadyInEvidence.includes(false)).length}`);
}

function compareReleaseVersions(a: string, b: string): number {
  const parse = (version: string) => {
    const [core, pre] = version.split('-');
    const [major, minor, patch] = core!.split('.').map(Number);
    const [stage, sequence] = pre?.split('.') ?? [];
    return [major!, minor!, patch!, stage === undefined ? 3 : ({ alpha: 0, beta: 1, rc: 2 } as Record<string, number>)[stage]!, Number(sequence ?? 0)];
  };
  const left = parse(a), right = parse(b);
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
  return 0;
}

export function formatResumeGatePlan(mode: 'not-run' | 'partial' | 'full', reason: string | undefined,
  partial: { requested: boolean; applied?: boolean; files?: number; invalidatedShardIds?: string[] }): string {
  if (mode === 'not-run') return 'gate 실행 없음';
  if (mode === 'full') return `전체 gate${reason ? ` (${reason})` : ''}`;
  return `부분 gate 계획 ${partial.requested && partial.applied ? `${partial.files}파일${partial.invalidatedShardIds?.length ? ` · 손상 receipt 재측 ${partial.invalidatedShardIds.join(',')}` : ''}` : '미상'}`;
}

/** Build the notes artifact consumed by prepare and publish from the recorded Git cut. */
export async function stageReleaseNotes(
  options: { version: string; to: string; out: string; from?: string },
  deps: { cwd?: string; root?: string; ledgerRoot?: string; redactionsPath?: string; callLLM?: (prompt: string) => Promise<string>; brain?: import('../release-loop/release-notes-brain.js').NotesBrainDeps } = {},
): Promise<{ from: string; to: string; commits: number; graphRunId?: string; notesWarning?: string }> {
  const { draftReleaseNotes, readLandedCommits, renderReleaseNotes } = await import('../../scripts/release-notes.js');
  const { configuredSecretCanaries, homeUserPattern, LEAK_MARKERS, loadPrivateRedactions,
    privateIdentifierMarkers, scanLeaks } = await import('../../scripts/public-export.js');
  const { sharedLineFindings } = await import('../../scripts/announce-loop/check-node.js');
  const { scanSecretCanaries } = await import('../ux-sim/secret-canary.js');
  const { redactSecretText } = await import('../debug/secret-redaction.js');
  const { parse: parseYaml } = await import('yaml');
  const { latestPublishedPreviousVersion } = await import('../release-loop/release-settings.js');
  const { customerCutsBefore } = await import('../release-loop/last-customer-cut.js');
  const cwd = deps.cwd ?? process.cwd();
  const git = (args: string[]) => defaultRunner('git', args, cwd);
  const version = options.version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('release notes: version must be x.y.z');
  if (!options.to) throw new Error('release notes: cut SHA is required');
  const ledgerRoot = deps.ledgerRoot ?? (process.env.ELANOUS_RELEASE_LIVE_READ_ROOT?.trim() || releaseLedgerRoot());
  const previousSource = () => {
    const reached = customerCutsBefore(version, ledgerRoot).find(cut => git(['cat-file', '-e', `${cut.commit}^{commit}`]).status === 0);
    if (reached) { console.error(`release notes: they start at ${reached.version}, the newest version that reached customers`); return reached.commit; }
    console.error('release notes: no version is recorded as received by customers; the last publication record is asked');
    const previous = latestPublishedPreviousVersion(version, ledgerRoot);
    const record = JSON.parse(readFileSync(join(ledgerRoot, 'release', previous, 'release.json'), 'utf8')) as { sourceCommit?: unknown };
    if (typeof record.sourceCommit !== 'string' || !record.sourceCommit) throw new Error('release notes: previous release has no source SHA');
    return record.sourceCommit;
  };
  const resolveCommit = (ref: string) => {
    const result = git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]);
    if (result.status !== 0) throw new Error('release notes: cannot resolve a cut SHA');
    return result.stdout.trim();
  };
  // Without a start the notes say only the neutral sentence: a missing record never stops a release. A start given by hand must exist.
  let noStart = '';
  const start = () => { try { return resolveCommit(previousSource()); } catch (error) { noStart = error instanceof Error ? error.message : String(error); return resolveCommit(options.to); } };
  const from = options.from ? resolveCommit(options.from) : start();
  const to = resolveCommit(options.to);
  if (git(['merge-base', from, to]).status !== 0) throw new Error('release notes: cuts do not share Git history');
  // The release graph creates one version-only commit on top of the landed changes.
  const versionFiles = new Set(['package.json', 'server.json', 'integrations/acp-registry/elanous/agent.json']);
  const changes = readLandedCommits(from, to, cwd).filter(commit => !(
    commit.sha === to && commit.subject === `release: ${version}`
    && commit.files.length > 0 && commit.files.every(file => versionFiles.has(file))
  ));
  const draftPath = `release/${version}-draft.md`;
  const versionDraft = git(['show', `${to}:${draftPath}`]);
  const fallback = versionDraft.status === 0 ? versionDraft : git(['show', `${to}:release/next.md`]);
  if (fallback.status !== 0 && !changes.length && !noStart) throw new Error('release notes: no draft at the fixed cut');
  const draft = fallback.status === 0 ? fallback.stdout : `# Elanous ${version}\n`;
  const redactions = loadPrivateRedactions(deps.redactionsPath);
  if (!redactions) throw new Error('release notes: private identifier list unavailable');
  const markers = [...LEAK_MARKERS, { marker: 'home-path', pattern: homeUserPattern('') }, ...privateIdentifierMarkers(redactions)];
  const canaries = configuredSecretCanaries();
  const leaks = (content: string) => content.includes('\0') || redactSecretText(content) !== content
    || scanSecretCanaries(canaries, [{ path: draftPath, content, kind: 'static-export' }]).verdict === 'leaked'
    || scanLeaks(cwd, [draftPath], markers, new Map([[draftPath, content]])).length > 0
    || content.split(/\r?\n/).some(line => sharedLineFindings(line).includes('B7'));

  const section = /^## What you get[^\S\r\n]*(?:\r?\n|$)([\s\S]*?)(?=^#{1,2}\s|(?![\s\S]))/m;
  let candidate = draft;
  let graphRunId: string | undefined;
  let notesWarning: string | undefined;
  const repoSource = resolve(import.meta.dir, '../..');
  const readPolicy = () => (parseYaml(readFileSync(join(repoSource, 'graphs/policies/release-proof.yaml'), 'utf8')) as {
    notes?: { what_you_get?: unknown; timeout_ms?: unknown; fallback?: unknown; not_yet?: unknown };
  }).notes;
  if (changes.length) {
    const policy = readPolicy();
    const mode = policy?.what_you_get ?? 'hard';
    if (mode !== 'hard' && mode !== 'advisory') throw new Error('release notes: invalid what_you_get policy');
    const timeoutMs = policy?.timeout_ms;
    if (typeof timeoutMs !== 'number' || !(timeoutMs > 0)) throw new Error('release notes: invalid summary timeout policy');
    const { releaseNotesTurn } = await import('../release-loop/release-notes-brain.js');
    const { dropNotYet, notYetInput, parseNotYet } = await import('../release-loop/not-yet-claims.js');
    const notYet = parseNotYet(policy?.not_yet);
    const callLLM = deps.callLLM ?? (async (prompt: string) => {
      const turn = await releaseNotesTurn(prompt, timeoutMs, deps.brain);
      console.error(`release notes: summary by ${turn.model}${turn.tried.length ? ` after ${redactSecretText(turn.tried.join(' · '))}` : ''}`);
      return turn.text;
    });
    const { runGraph } = await import('../graph-runner/runner.js');
    const input = notYetInput(renderReleaseNotes(draftReleaseNotes(changes.filter(commit => !leaks(commit.subject)), from, to)), notYet);
    let rejectedOutput = false;
    let brainFailure = '';
    const run = await runGraph(join(repoSource, 'graphs/release-notes/graph.yaml'), {
      input, quiet: true, routeGraphEvents: false,
      deps: { root: deps.root ?? effectiveInstanceRoot(), callLLM: async prompt => {
        const output = await callLLM(prompt).catch(error => { brainFailure = redactSecretText(error instanceof Error ? error.message : String(error)); throw error; });
        if (leaks(output)) {
          rejectedOutput = true;
          throw new Error('release notes: summary failed public leak check');
        }
        return output;
      } },
    });
    const [node] = run.nodes;
    if (rejectedOutput) throw new Error('release notes: summary failed public leak check');
    graphRunId = run.runId;
    let summary = node?.ok && typeof node.output === 'string' ? node.output : '';
    if (!node?.ok || typeof node.output !== 'string') {
      const neutral = brainFailure && typeof policy?.fallback === 'string' ? policy.fallback.trim() : '';
      if (!neutral) throw new Error(`release notes: summary graph failed${brainFailure ? `: ${brainFailure}` : ''}`);
      summary = `- ${neutral}`;
      notesWarning = `A person must edit the release notes before publish (${options.out}): no brain could summarize, so What you get has only a neutral sentence — ${brainFailure}`;
      console.error(`release notes: ${notesWarning}`);
    }
    const checked = dropNotYet(summary.replace(/ \(#\d+\)/g, '').trim(), notYet);
    if (checked.dropped.length) debug.log('release-notes', 'not-yet-dropped', { version, dropped: checked.dropped }, { level: 'warn' });
    // Every sentence dropped must not stop the release at the cut: the same neutral line as «no brain» stands in.
    const body = checked.body || (checked.dropped.length && typeof policy?.fallback === 'string' ? `- ${policy.fallback.trim()}` : '');
    const heading = `## What you get\n\n${body}\n\n`;
    candidate = section.test(draft) ? draft.replace(section, () => heading) : `${draft.trimEnd()}\n\n${heading}`;
    const actual = section.exec(candidate)?.[1]?.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
    if (!actual || !/[\p{L}\p{N}]/u.test(actual)) {
      notesWarning = `${draftPath}: What you get is empty or missing`;
      if (mode === 'hard') throw new Error(notesWarning);
    }
  }
  if (noStart) {
    const heading = `## What you get\n\n- ${String(readPolicy()?.fallback ?? '').trim()}\n\n`;
    candidate = section.test(draft) ? draft.replace(section, () => heading) : `${draft.trimEnd()}\n\n${heading}`;
    notesWarning = `A person must edit the release notes before publish (${options.out}): no earlier version was found to start from, so What you get has only a neutral sentence — ${redactSecretText(noStart)}`;
    console.error(`release notes: ${notesWarning}`);
  }
  // A heading with nothing under it tells the reader nothing. A committed draft that was not written anew stays as it is.
  if (candidate !== draft) candidate = candidate.replace(/^## (?!What you get)[^\n]*\n\s*(?=^## |(?![\s\S]))/gm, '').trimEnd() + '\n';
  candidate = candidate.replace(/ \(#[0-9]+\)/g, '');
  if (!candidate.trim() || leaks(candidate)) throw new Error('release notes: public draft failed leak or content check');
  mkdirSync(dirname(options.out), { recursive: true });
  const staging = mkdtempSync(join(dirname(options.out), '.release-notes-'));
  try {
    const temp = join(staging, 'notes.md');
    writeFileSync(temp, candidate);
    renameSync(temp, options.out);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return { from, to, commits: changes.length, graphRunId, notesWarning };
}

export function registerReleaseCommands(program: Command, releaseRunDeps: UnattendedReleaseDeps = {}, landedDeps: LandedButYellowDeps = {}, hqDeps: HqDeps = {}, lightRcDeps: LightRcDeps = {}, rehearsalDeps: RehearsalDeps = {}, resumeDeps: RecoverReleaseDeps = {}, checklistEvidenceReader?: ChecklistEvidenceReader, manualSeatClaimDeps: ManualSeatClaimDeps = {}): void {
  registerRfcCommands(program);
  const release = program.command('release').description('공개 배포 한 판 — prepare(로컬) → publish(--yes) → verify (docs/manual/MANUAL-versioning-and-release-2026-09-25.md)');
  release.command('trace <file>').description('Find published release records matching file content')
    .action((file: string) => {
      const matches = lookupFileTrace(releaseLedgerRoot(), file);
      console.log(matches.length ? JSON.stringify(matches, null, 2) : 'No traceability record exists for this file content.');
    });
  release.command('roster-reconcile').description('Repair release evidence and remove landed train entries')
    .requiredOption('--version <v>', 'Release board').option('--since <iso>', 'Start of the landing window')
    .option('--repo <dir>', 'Repository checkout').option('--json', 'Print JSON')
    .action(async options => {
      const { reconcileRoster } = await import('../release-loop/roster-reconcile.js');
      const result = reconcileRoster(options);
      await writeStdoutJson(JSON.stringify(result, null, options.json ? undefined : 2) + '\n');
    });
  // MAC-UPDATE-FEED-PUBLISH: the feed check pulls release-only modules, so it loads only when the command runs.
  release.command('feed').command('check').option('--version <version>').action(async (o: { version?: string }) => {
    const { checkReleaseFeed } = await import('../../scripts/release-loop/release-feed-check.js');
    try { console.log(JSON.stringify(await checkReleaseFeed(o.version))); }
    catch (e) { console.error(e instanceof Error ? e.message : String(e)); process.exitCode = 1; }
  });
  registerReleaseRunStatusCommand(release);
  registerReleaseCritpathCommand(release);
  registerReleaseGraphCommands(release);
  registerReleaseCadenceCommands(release);
  registerReleaseCurrentCommands(release);
  registerReleaseRevisionCommands(release);
  release.command('gate-shards').description('실행 중에도 읽는 게이트 조각 원장(시도·귀속·증거)')
    .requiredOption('--version <v>', '조회할 판').option('--all', '과거 전이와 재시도까지 조회').option('--json', '결과 JSON')
    .option('--offset <N>', 'JSON 결과에서 건너뛸 조각 수', '0').option('--limit <N>', 'JSON 한 페이지의 조각 수', '20')
    .action(async (o: { version: string; all?: boolean; json?: boolean; offset: string; limit: string }) => {
      const boardPath = gateShardsPath(o.version, releaseRunDeps.ledgerRoot ?? releaseLedgerRoot());
      const board = readGateShards(boardPath);
      if (board?.shards.some((shard) => shard.state === 'stop-requested')) {
        try {
          const [{ reconcileStaleGateShardBoard }, { defaultKubectl }] = await Promise.all([
            import('../../scripts/release-loop/gate-runtime.js'),
            import('../task-orchestrator/surfaces/self-implement-pod.js'),
          ]);
          const result = reconcileStaleGateShardBoard({ version: o.version, board: board.shards, kubectl: defaultKubectl });
          const changed = result.board.some((shard, index) => shard !== board.shards[index]);
          if (changed) {
            const ledgerPath = gateShardLedgerPath(o.version, releaseRunDeps.ledgerRoot ?? releaseLedgerRoot());
            const attemptIds = new Map(board.shards.flatMap((shard) => shard.attemptId ? [[shard.id, shard.attemptId] as const] : []));
            for (const state of ['done', 'failed', 'timeout'] as const) {
              const finalized = result.finalized.filter((item) => item.state === state);
              if (!finalized.length) continue;
              for (const item of finalized) {
                const ledgerErrors = appendGateShardLifecycleState(ledgerPath, [item.shard], state, item.endedAt, item.endedAt, attemptIds);
                for (const error of ledgerErrors) debug.log('release-loop.gate', 'shard-stop-ledger-write-failed', {
                  runId: board.runId ?? null, version: o.version, shard: item.shard, error,
                }, { level: 'error' });
              }
            }
            const latest = readGateShardLedger(ledgerPath);
            const terminalRows = latest ? latestGateShardLedgerAttempts(latest.rows, attemptIds) : new Map();
            const ledgerConfirmed = new Set(result.finalized.filter((item) => terminalRows.get(item.shard)?.state === item.state).map((item) => item.shard));
            const confirmedBoard = result.board.map((shard) => result.finalized.some((item) => item.shard === shard.id)
              && !ledgerConfirmed.has(shard.id) ? board.shards.find((prior) => prior.id === shard.id) ?? shard : shard);
            if (ledgerConfirmed.size) updateGateShards(boardPath,
              (current) => mergeGateShardBoardChanges(current, board.shards, confirmedBoard, new Date(), true));
          } else debug.log('release-loop.gate', 'shard-stop-unmeasured', { runId: board.runId ?? null, version: o.version,
            pending: board.shards.filter((shard) => shard.state === 'stop-requested').map((shard) => shard.id) }, { level: 'warn' });
        } catch (error) {
          debug.log('release-loop.gate', 'shard-stop-reconcile-failed', { runId: board.runId ?? null, version: o.version,
            error: String(error) }, { level: 'warn' });
        }
      }
      const path = gateShardLedgerPath(o.version, releaseRunDeps.ledgerRoot ?? releaseLedgerRoot());
      const ledger = readGateShardLedger(path);
      if (!ledger) throw new CliUserError(`게이트 조각 원장 없음: ${o.version}`, '게이트가 시작되면 다시 조회하세요.');
      const rows = o.all ? ledger.rows : latestGateShardLedger(ledger.rows);
      if (o.json) {
        const offset = Number(o.offset), limit = Number(o.limit);
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100)
          throw new CliUserError('--offset must be non-negative and --limit must be between 1 and 100.');
        const maxJsonPageBytes = GATE_SHARD_JSON_PAGE_MAX_BYTES;
        const base = { version: o.version, path, malformed: ledger.malformed, totalRows: rows.length, offset, limit };
        let page = rows.slice(offset, offset + limit);
        const serialize = (items: typeof page) => JSON.stringify({ ...base,
          returned: items.length, nextOffset: offset + items.length < rows.length ? offset + items.length : null, rows: items });
        while (page.length > 1 && Buffer.byteLength(serialize(page)) + 1 > maxJsonPageBytes) page = page.slice(0, -1);
        if (page.length === 1 && Buffer.byteLength(serialize(page)) + 1 > maxJsonPageBytes)
          throw new CliUserError(`게이트 조각 행 ${offset}이 JSON 페이지 상한 ${maxJsonPageBytes}바이트를 초과합니다.`, '원장 행을 줄이거나 별도 조회 경로를 사용하세요.');
        await writeStdoutJson(`${serialize(page)}\n`);
      }
      else {
        console.log(`${o.version} 조각 ${rows.length} · 읽지 못한 행 ${ledger.malformed} · ${path}`);
        for (const row of rows) console.log(`${row.phase}/${row.shardId} ${row.state} ${row.host ?? '?'} rc=${row.rc ?? '?'} ${row.ran ?? '?'}시험 · 실패 ${row.failureIds?.length ?? '?'} · 귀속 ${row.attribution} · ${row.files.length}파일${row.stopReason ? ` · ${row.stopReason}` : ''}`);
      }
    });
  const schedule = release.command('schedule').description('판별 컷·착지 마감 조회·갱신');
  const scheduleLedgerRoot = () => releaseRunDeps.ledgerRoot ?? releaseLedgerRoot();
  const ledgerFenceDeps = (): HqDeps => getElanousConfigDirOverride() && !hqDeps.store && !getUserConfig().hq?.arbiter
    ? { ...hqDeps, store: fileLeaseStore(join(effectiveInstanceRoot(), 'hq', 'lease.json')), seenPath: join(effectiveInstanceRoot(), 'hq', 'seen-generation'), localPath: join(effectiveInstanceRoot(), 'hq', 'local.json') }
    : hqDeps;
  const mayWriteLedger = (command: string, override: boolean, ledgerRoot: string) => {
    if (isIsolatedLedgerWriteRoot(ledgerRoot)) {
      try { debug.log('hq.fence', 'skipped-isolated', { root: ledgerRoot, command }); } catch { /* observation is fail-soft */ }
      return true;
    }
    return hqCliWriteAllowed(command, override, ledgerFenceDeps());
  };
  // PUBLISH-TIME-FROM-GATE: the measured cut→publish window comes from the same ledger as the schedule (prod by default).
  const publishMeasure = () => measurePublishWindow({ root: defaultReleaseGraphRunsRoot(scheduleLedgerRoot()) });
  schedule.command('list').option('--json', '결과 JSON').action((o: { json?: boolean }) => {
    const rows = listSchedules(scheduleLedgerRoot());
    if (o.json) console.log(JSON.stringify(rows));
    else for (const row of rows) console.log(formatSchedule(row));
  });
  schedule.command('show').requiredOption('--version <v>', '조회할 판').option('--json', '결과 JSON')
    .action((o: { version: string; json?: boolean }) => {
      const row = getSchedule(o.version, scheduleLedgerRoot());
      if (!row) throw new CliUserError(`없는 판 일정: ${o.version}`, '판 일정 등록: elanous release schedule set --version <v> --cut-at <iso> --land-by <iso>');
      const measure = publishMeasure();
      const proposedPublishAt = proposePublishAt(row.cutAt, measure);
      if (o.json) console.log(JSON.stringify({ ...row, proposedPublishAt, measuredPublishMedianSeconds: measure.medianSeconds, measuredPublishSamples: measure.samples.map(({ version, seconds }) => ({ version, seconds })) }));
      else { console.log(formatSchedule(row)); console.log(formatPublishProposal(row.cutAt, measure)); }
    });
  schedule.command('sweep-due').description('증분 스윕의 3시간·컷 90분 전 실행 시각 판정')
    .requiredOption('--version <v>', '조회할 판')
    .requiredOption('--dirty-files <n>', '현재 증분 스윕 대상 파일 수')
    .option('--last-sweep-at <iso>', '마지막 성공 스윕 시각(없으면 증명서 측정 시각)')
    .option('--at <iso>', '판정 시각(기본 현재 시각)').option('--json', '결과 JSON')
    .action((o: { version: string; dirtyFiles: string; lastSweepAt?: string; at?: string; json?: boolean }) => {
      const root = scheduleLedgerRoot();
      const row = getSchedule(o.version, root);
      if (!row) throw new CliUserError(`없는 판 일정: ${o.version}`);
      const dirtyFiles = Number(o.dirtyFiles);
      if (!Number.isSafeInteger(dirtyFiles) || dirtyFiles < 0) throw new CliUserError('--dirty-files는 0 이상의 정수여야 한다');
      const certificate = readSweepCertificate(join(root, 'release', o.version, 'gate-logs', 'cut', 'receipts'));
      const lastSweepAt = o.lastSweepAt ?? (certificate ? new Date(certificate.measuredAt).toISOString() : null);
      const at = o.at ?? new Date().toISOString();
      const decision = planIncrementalSweepTick({ now: at, cutAt: row.cutAt, lastSweepAt,
        certificateMeasuredAt: certificate?.measuredAt ?? null, dirtyFiles });
      const result = { version: o.version, at, cutAt: row.cutAt, lastSweepAt, decision };
      if (o.json) console.log(JSON.stringify(result));
      else console.log(decision ? `${o.version} 증분 스윕 예정 · ${decision.reason} · 대상 ${decision.dirtyFiles}파일 · 증명서 나이 ${decision.certificateAgeMs === null ? '측정 불가' : `${Math.floor(decision.certificateAgeMs / 60_000)}분`} · ${decision.dueAt}`
        : `${o.version} 증분 스윕 시각 아님`);
    });
  schedule.command('set').requiredOption('--version <v>', '갱신할 판')
    .option('--cut-at <iso>', '오프셋 포함 컷 시각').option('--land-by <iso>', '오프셋 포함 착지 마감')
    .option('--freeze-from <iso>', '동결 시작').option('--freeze-until <iso>', '동결 종료')
    .option('--publish-at <iso>', '오프셋 포함 발행 시각(실측 컷→발행 중앙값보다 짧으면 경고 · 제안은 schedule show)')
    .option('--rehearsal-at <iso>', '오프셋 포함 리허설 시각')
    .option('--json', '결과 JSON').option('--hq-override')
    .action((o: { version: string; cutAt?: string; landBy?: string; freezeFrom?: string; freezeUntil?: string; publishAt?: string; rehearsalAt?: string; json?: boolean; hqOverride?: boolean }) => {
      if (o.cutAt === undefined && o.landBy === undefined && o.freezeFrom === undefined && o.freezeUntil === undefined && o.publishAt === undefined && o.rehearsalAt === undefined) throw new CliUserError('갱신할 시각을 지정하라', '--cut-at <iso> 또는 --land-by <iso> 또는 --publish-at <iso> 또는 --rehearsal-at <iso>');
      if (!mayWriteLedger('release schedule set', Boolean(o.hqOverride), scheduleLedgerRoot())) return;
      const row = setSchedule(o.version, { cutAt: o.cutAt, landBy: o.landBy, freezeFrom: o.freezeFrom, freezeUntil: o.freezeUntil, publishAt: o.publishAt, rehearsalAt: o.rehearsalAt }, process.env.ELANOUS_TRACK || 'cli', scheduleLedgerRoot());
      // A stored publish time shorter than the measured median warns on stderr (one line) — --json stdout stays parseable.
      if (row.publishAt && (o.publishAt !== undefined || o.cutAt !== undefined)) {
        const measure = publishMeasure();
        const warning = publishWindowWarning(row.cutAt, row.publishAt, measure);
        debug.log('release.schedule', 'publish-window', { version: row.version, cutAt: row.cutAt, publishAt: row.publishAt, medianSeconds: measure.medianSeconds, samples: measure.samples.length, warned: warning !== null });
        if (warning) console.error(warning);
      }
      if (o.json) console.log(JSON.stringify(row)); else console.log(formatSchedule(row));
    });
  release.command('place <id>').description('칸의 우선순위·마감·용량으로 판 배치')
    .option('--priority <priority>', 'P0|P1|P2').option('--dry-run', '이동 없이 배치 보기')
    .action((id: string, opts: { priority?: string; dryRun?: boolean }) => {
      const rows = listSchedules(scheduleLedgerRoot());
      const found = rows.flatMap(({ version }) => listChecklist(version).items.filter((item) => item.id === id));
      if (found.length !== 1) throw new CliUserError(found.length ? `여러 판의 같은 칸: ${id}` : `없는 칸: ${id}`, 'release checklist add 로 칸을 먼저 만든다');
      const item = found[0]!;
      if (!item.owner) throw new CliUserError(`담당 없는 칸: ${id}`);
      const who = process.env.ELANOUS_TRACK;
      if (who && !isOpFaceSeat(who) && !ownerMatches(item.owner, parseOwner(who).seat)) throw new CliUserError('남의 칸 당기기 거부 — COO 에 요청');
      if (!opts.dryRun && !isOpFaceSeat(who)) throw new CliUserError('판 배치는 COO 에 요청 — 자리는 이유와 함께 release checklist move 로 다음 판에만 이월');
      if (!opts.dryRun && !mayWriteLedger('release place', false, scheduleLedgerRoot())) return;
      const priority = opts.priority ?? item.priority;
      if (!priority) throw new CliUserError(`우선순위가 없는 칸: ${id} — --priority P0|P1|P2 를 지정하라`);
      const result = placeCell({ id, title: item.title, owner: item.owner, priority: priority as PlacementPriority, predecessors: item.predecessors ?? [], deadlineVersion: item.deadlineVersion, ceoMinutes: item.ceoMinutes, ceoDate: item.ceoDate, ...(item.accelerator === true ? { accelerator: true } : {}) }, { schedules: rows, dryRun: opts.dryRun, by: who ?? 'cli' });
      console.log(`${opts.dryRun ? '· 드라이런' : '✅'} ${id} ${result.from ?? '-'} → ${result.version} · ${result.reason}${result.displaced.length ? ` · P2 이월 ${result.displaced.map((row) => row.id).join(', ')}` : ''}`);
    });
  release.command('rebalance').description('마감 2시간 전 미시작 칸을 다음 판으로')
    .requiredOption('--version <v>', '대상 판').option('--dry-run', '이동 없이 보기')
    .action((opts: { version: string; dryRun?: boolean }) => {
      if (process.env.ELANOUS_TRACK !== 'OP' && !opts.dryRun) throw new CliUserError('판 이월은 COO 에 요청');
      if (!opts.dryRun && !mayWriteLedger('release rebalance', false, scheduleLedgerRoot())) return;
      const { decisions, blocked } = rebalance(opts.version, { schedules: listSchedules(scheduleLedgerRoot()), dryRun: opts.dryRun });
      for (const row of decisions) console.log(`${opts.dryRun ? '· 드라이런' : '✅'} ${row.id} ${row.from} → ${row.version} · ${row.reason}`);
      for (const row of blocked) console.log(`⛔ ${row.id} ${row.from} → ${row.to} 이월 거부 · ${row.reason}`);
      if (!decisions.length && !blocked.length) console.log('이월할 미시작 칸 없음');
    });
  release.command('rollover-stranded').description('옛 판에 갇힌 yellow 칸을 현재/대상 판으로 1회 정리(중복 0)')
    .requiredOption('--to <v>', '이월 대상 판')
    .option('--dry-run', '이동 없이 전후 목록만 보기')
    .option('--json', '구조화 영수증 JSON 출력')
    .action(async (opts: { to: string; dryRun?: boolean; json?: boolean }) => {
      if (!opts.dryRun && !mayWriteLedger('release rollover-stranded', false, scheduleLedgerRoot())) return;
      const receipt = reconcileStrandedBoards({ currentVersion: opts.to, dryRun: opts.dryRun });
      if (opts.json) { await writeStdoutJson(`${JSON.stringify(receipt)}\n`); return; }
      const totalBefore = receipt.before.reduce((n, b) => n + b.eligibleIds.length, 0);
      const totalAfter = receipt.after.reduce((n, b) => n + b.eligibleIds.length, 0);
      console.log(`${opts.dryRun ? '· 드라이런' : '✅'} rollover-stranded → ${receipt.targetVersion} · before=${totalBefore} · moved=${receipt.moved.length} · dedup=${receipt.skippedDuplicates.length} · after=${totalAfter}`);
    });
  release.command('budget').description('판의 P0/P1 루브릭 S(0~3) 분포·합계·미기입 칸 조회(읽기 전용)')
    .requiredOption('--version <v>', '조회할 판 또는 별칭')
    .option('--json', '결과 JSON')
    .action(async (opts: { version: string; json?: boolean }) => {
      const version = checklistVersion(opts.version, checklistCodenames());
      const byPriority = {
        P0: { s: { 0: 0, 1: 0, 2: 0, 3: 0 }, total: 0, missing: 0 },
        P1: { s: { 0: 0, 1: 0, 2: 0, 3: 0 }, total: 0, missing: 0 },
      };
      for (const item of readRubricItems(version, releaseLedgerRoot())) {
        if (item.priority !== 'P0' && item.priority !== 'P1') continue;
        const group = byPriority[item.priority];
        const s = parseRubricS(item.evidence ?? '') ?? parseRubric(item.title)?.S ?? parseRubricS(item.title);
        if (s === null) group.missing++;
        else { group.s[s as 0 | 1 | 2 | 3]++; group.total += s; }
      }
      const result = { version, byPriority, total: byPriority.P0.total + byPriority.P1.total, missing: byPriority.P0.missing + byPriority.P1.missing };
      if (opts.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
      else {
        for (const [priority, group] of Object.entries(byPriority)) console.log(`${priority} · S 0:${group.s[0]} 1:${group.s[1]} 2:${group.s[2]} 3:${group.s[3]} · 합계 ${group.total} · S 미기입 ${group.missing}`);
        console.log(`합계 ${result.total} · S 미기입 ${result.missing}`);
      }
    });
  release.command('pull-forward').description('다음 판 P0/P1 칸을 지금 판으로 당길 계획만 조회')
    .option('--dry-run', '원장 이동 없이 계획만 보기').option('--traffic <path>', 'OP traffic.json 경로')
    .option('--checkout <dir>', '대상 저장소 체크아웃(기본 harness.defaultRepo 또는 현재 디렉터리)')
    .option('--json', '구조화 계획 출력')
    .action((opts: { dryRun?: boolean; traffic?: string; checkout?: string; json?: boolean }) => {
      if (!opts.dryRun) throw new CliUserError('pull-forward는 --dry-run 계획만 지원한다');
      const signal = readTrafficSignal(opts.traffic);
      if (!signal || 'unreadable' in signal) throw new CliUserError('traffic.json을 읽지 못해 hold·신호 순서를 확인할 수 없다');
      const checkout = resolve(opts.checkout ?? getUserConfig().harness?.defaultRepo ?? process.cwd());
      if (!existsSync(checkout) || !statSync(checkout).isDirectory()) throw new CliUserError(`대상 저장소 체크아웃이 없다: ${checkout}`);
      const root = spawnSync('git', ['-C', checkout, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 5_000 });
      if (root.status !== 0 || !root.stdout?.trim() || realpathSync(root.stdout.trim()) !== realpathSync(checkout))
        throw new CliUserError(`대상 저장소의 Git 체크아웃 루트가 아니다: ${checkout}`);
      const checkoutReal = realpathSync(checkout);
      const now = new Date();
      const schedules = listSchedules(scheduleLedgerRoot());
      const versions = [...new Set([...schedules.map((row) => row.version), ...features.assignedVersions()])];
      const checklists = new Map(versions.map((version) => [version, listChecklist(version).items] as const));
      const placement = pullForwardPlacementConfig();
      const result = planPullForward({ now, schedules, checklists, released: features.releasedVersion(),
        merged24h: mergedPrsLast24h(now), ...placement, signal,
        targetPathExists: (path) => {
          try {
            const targetReal = realpathSync(join(checkout, path));
            const inside = relative(checkoutReal, targetReal);
            return inside !== '..' && !inside.startsWith(`..${sep}`)
              && !isAbsolute(inside) && statSync(targetReal).isFile();
          } catch { return false; }
        } });
      if (opts.json) return writeStdoutJson(`${JSON.stringify(result)}\n`);
      for (const row of result.decisions) console.log(`· 드라이런 ${row.id} ${row.from} → ${row.version} · ${row.reason}`);
      for (const row of result.blocked) console.log(`⛔ ${row.id} ${row.from} → ${row.to} 당김 보류 · ${row.reason}`);
      if (!result.decisions.length && !result.blocked.length) console.log('당겨올 칸 없음');
    });
  const ceoMinutes = (value: string): number => {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new CliUserError('대표 손 분량은 0 이상의 정수 분이어야 한다');
    return Number(value);
  };
  const checklist = release.command('checklist').description('판별 확인표 조회·갱신')
    .option('--version <v>', '판 또는 별칭(기본: package.json 의 개발판에서 -dev.N 제거)')
    .option('--json', '결과 JSON')
    .option('--hq-override', '본부 임대 거부를 관측하며 수동 우회');
  const mayWrite = (cmd: Command) => mayWriteLedger(`release checklist ${cmd.name()}`, Boolean(cmd.optsWithGlobals().hqOverride), releaseLedgerRoot());
  const context = readChecklistContext;
  const withContext = (cmd: Command) => cmd.option('--version <v>', '판 또는 별칭').option('--json', '결과 JSON').option('--hq-override', '본부 임대 거부를 관측하며 수동 우회');
  const actor = () => process.env.ELANOUS_TRACK || 'cli';
  withContext(checklist.command('rubric').description('루브릭 채점(읽기 전용)'))
    .action(async (_opts: unknown, cmd: Command) => {
      if (cmd.opts().version === undefined && cmd.parent?.opts().version === undefined) throw new CliUserError('조회할 판을 지정하라', '--version <v>');
      const { version, json } = context(cmd);
      const items = readRubricItems(version, releaseLedgerRoot());
      const rows = items.flatMap((item) => {
        const rubric = parseRubric(`${item.title}\n${item.evidence ?? ''}`);
        if (!rubric) return [];
        const score = rubricScore(rubric);
        return [{ id: item.id, score, grade: rubricGrade(score), priority: item.priority ?? null }];
      }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      const missing = items.length - rows.length;
      if (json) { await writeStdoutJson(`${JSON.stringify({ version, rows, missing })}\n`); return; }
      console.log('id · 점수 · 등급 · 현재 우선순위');
      for (const row of rows) console.log(`${row.id} · ${row.score} · ${row.grade} · ${row.priority ?? '-'}`);
      console.log(`루브릭 없는 칸 ${missing}`);
    });
  withContext(checklist.command('refs <doc>').description('문서를 인용하는 칸 — 모든 판의 구현 현황(읽기 전용)'))
    .option('--lint', '문서 절과 칸 인용을 양방향 대조(읽기 전용)')
    .action(async (doc: string, opts: { lint?: boolean }, cmd: Command) => {
      if (!doc.trim() || doc.trim().startsWith('#')) throw new CliUserError(`잘못된 문서: ${doc}`, '저장소 상대 경로[#절] — 예: docs/RFC-x.md#§3');
      const { json } = context(cmd);
      const ledgerRoot = releaseLedgerRoot();
      const checklists = features.assignedVersions(ledgerRoot).map((version) => listChecklist(version, ledgerRoot));
      if (opts.lint) {
        const path = doc.trim().split('#')[0]!.replace(/^\.\//, '');
        const roots = refRoots();
        normalizeRefs([path], roots);
        const file = roots.map((root) => join(root, path)).find((candidate) => {
          try { return statSync(candidate).isFile(); } catch { return false; }
        })!;
        const result = lintDocRefs(path, readFileSync(file, 'utf8'), checklists);
        debug.log('release.checklist', 'refs-lint', { doc, sections: result.sections.length, uncovered: result.uncoveredSections.length, dangling: result.danglingRefs.length });
        if (json) { await writeStdoutJson(`${JSON.stringify({ doc, ...result })}\n`); return; }
        console.log(`칸 없는 절: ${result.uncoveredSections.join(', ') || '없음'}`);
        console.log(`없는 절을 가리키는 칸: ${result.danglingRefs.map(({ version, id, ref }) => `${version} ${id} ${ref}`).join(' · ') || '없음'}`);
        console.log(`절 ${result.sections.length} · 칸 없는 절 ${result.uncoveredSections.length} · 없는 절을 가리키는 칸 ${result.danglingRefs.length}`);
        return;
      }
      const rows = cellsReferencingDoc(doc, checklists);
      const byStatus = { green: 0, yellow: 0, red: 0, done: 0 } as Record<ChecklistStatus, number>;
      for (const row of rows) byStatus[row.status] += 1;
      debug.log('release.checklist', 'refs-read', { doc, rows: rows.length });
      if (json) { await writeStdoutJson(`${JSON.stringify({ doc, rows, byStatus })}\n`); return; }
      console.log(renderRefsStatus(rows));
      console.log(`칸 ${rows.length} · 🟢 ${byStatus.green} · 🟡 ${byStatus.yellow} · 🔴 ${byStatus.red} · ✅ ${byStatus.done}`);
    });
  registerChecklistReadCommands(checklist, checklistEvidenceReader);
  withContext(checklist.command('progress-sync').description('Linear 일일 진행 요약 계획 · --live 에서만 댓글 발송'))
    .option('--live', '요약을 Linear 에 댓글로 발송(판별 뒤에만 사용)')
    .action(async (opts: { live?: boolean }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (!version) throw new CliUserError('조회할 판을 지정하라', '--version <v>');
      const result = await syncLinearProgress({ version, live: opts.live === true });
      if (json) { await writeStdoutJson(`${JSON.stringify(result)}\n`); return; }
      console.log(`Linear 진행 요약 ${result.day} · 계획 ${result.planned} · 발송 ${result.posted} · 중복 건너뜀 ${result.skipped} · 실패 ${result.failed}`);
      for (const row of result.plan) console.log(`· ${row.issue} ${row.action}: ${row.body.split('\n').slice(0, 4).join(' / ')}`);
    });
  withContext(checklist.command('landed-but-yellow').description('병합 PR 이 있지만 노랑·빨강인 칸(기본 읽기 전용)'))
    .option('--owner <owner>', '자리 또는 하위 자리로 거르기')
    .option('--open', '미발행 일정 판 중 칸이 있는 판 전부')
    .option('--apply-evidence', '확실한 PR 짝의 근거를 붙인다(상태는 그대로)')
    .option('--dry-run', '근거 추가 없이 계획만 출력')
    .option('--limit <ms>', '병합 PR 창 조회 시간 상한(밀리초) — 기본 무제한, 명시하면 초과 시 부분 결과와 stopReason·남은 칸 판 목록을 낸다')
    .option('--time-budget <ms>', 'deprecated alias of --limit')
    .action(async (opts: { owner?: string; open?: boolean; applyEvidence?: boolean; dryRun?: boolean; limit?: string; timeBudget?: string }, cmd: Command) => {
      // Stage timings (LANDED-YELLOW-FAST): which step ate the time — `elanous logs --category release.landed-yellow`.
      let stageAt = performance.now();
      const stage = (name: string, data: Record<string, unknown>) => {
        const at = performance.now();
        debug.log('release.landed-yellow', 'stage', { stage: name, ms: Math.round(at - stageAt), ...data });
        stageAt = at;
      };
      // A standalone CLI's debug.log reaches logs.db only through a registered sink (pr land #6701 lesson). Fail-open, 1s cap.
      const registerLogSink = landedDeps.registerLogSink ?? (landedDeps.run || landedDeps.runAsync ? undefined
        : async () => (await import('../domains/standalone-log-sink.js')).registerStandaloneLogSink('release-landed-yellow'));
      if (registerLogSink) {
        let sinkTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([registerLogSink(), new Promise<void>((resolve) => { sinkTimer = setTimeout(resolve, 1000); })]);
        } catch { /* observability is fail-open */ } finally { clearTimeout(sinkTimer); }
      }
      stageAt = performance.now();
      try {
        const inherited = cmd.parent?.opts() as { version?: string; json?: boolean } | undefined;
        const local = cmd.opts() as { version?: string; json?: boolean };
        if (opts.open && (local.version !== undefined || inherited?.version !== undefined)) throw new CliUserError('--open 과 --version 을 함께 쓸 수 없다');
        const json = local.json ?? inherited?.json;
        if (opts.owner !== undefined) parseOwner(opts.owner);
        const includeOpenHistory = opts.open || local.version !== undefined || inherited?.version !== undefined;
        const released = includeOpenHistory ? (landedDeps.released ?? features.releasedVersion)() : '';
        // readSchedules() initializes SQLite when the ledger does not exist. This query is read-only.
        const schedules = includeOpenHistory
          ? landedDeps.schedules?.() ?? (existsSync(join(releaseLedgerRoot(), 'release', 'features.sqlite')) ? features.readSchedules() : [])
          : [];
        const openSnapshots = schedules
          .filter(({ version }) => isReleaseVersion(version) && (!released || compareReleaseVersions(version, released) > 0))
          .sort((a, b) => compareReleaseVersions(a.version, b.version))
          .map(({ version }) => (landedDeps.checklist ?? listChecklist)(version)).filter((snapshot) => snapshot.items.length > 0);
        stage('snapshots', { n: openSnapshots.length, schedules: schedules.length });
        if (opts.open && !openSnapshots.length) {
          if (json) await writeStdoutJson('[]\n'); else console.log('열린 판 없음');
          return;
        }
        if (opts.applyEvidence && !opts.dryRun && !mayWrite(cmd)) return;
        const snapshots = opts.open ? openSnapshots : [(landedDeps.checklist ?? listChecklist)(context(cmd).version)];
        const now = (landedDeps.now ?? (() => new Date()))();
        // --version 도 --open 과 같은 판 전체 최초 수정일로 병합 PR 을 찾는다 — 선택 판 칸의 updatedAt 에 묶이면 그보다 오래 전에 병합된 PR 을 놓친다(LBY-VERSION-OPEN-MISMATCH · OPT #4059).
        const sinceSnapshots = opts.open ? snapshots : [...openSnapshots, ...snapshots];
        const updated = sinceSnapshots.flatMap(({ items }) => items
          .filter((item) => (item.status === 'yellow' || item.status === 'red') && (opts.owner === undefined || ownerMatches(item.owner, opts.owner)))
          .map((item) => Date.parse(item.updatedAt)).filter((at) => Number.isFinite(at)));
        const since = updated.length ? new Date(updated.reduce((earliest, at) => Math.min(earliest, at))).toISOString().slice(0, 10)
          : new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
        if (opts.limit !== undefined && opts.timeBudget !== undefined) throw new CliUserError('--limit 과 --time-budget 중 하나만 지정할 수 있다');
        const timeBudget = opts.limit ?? opts.timeBudget;
        const timeBudgetMs = timeBudget === undefined ? undefined : Number(timeBudget);
        if (timeBudgetMs !== undefined && (!Number.isFinite(timeBudgetMs) || timeBudgetMs <= 0)) {
          throw new CliUserError(`잘못된 시간 상한: ${timeBudget}`, '--limit <ms> — 양의 밀리초 수치');
        }
        const syncRun = landedDeps.run;
        const runAsync: MergedPrRunner = landedDeps.runAsync ?? (syncRun ? async (command, args, cwd) => syncRun(command, args, cwd) : defaultMergedPrRunner);
        const cacheFile = landedDeps.mergedPrCacheFile?.() ?? ((landedDeps.run || landedDeps.runAsync) ? undefined : join(releaseLedgerRoot(), 'release', 'landed-but-yellow-cache.json'));
        const { prs, truncated, calls, stopReason, remainingWindows } = await fetchMergedChecklistPrs(since, now, runAsync, process.cwd(), {
          ...(cacheFile ? { cacheFile } : {}),
          timeBudgetMs,
        });
        stage('merged-prs', { n: prs.length, calls, since, truncated, ...(stopReason !== undefined ? { stopReason, remainingWindows: remainingWindows.length } : {}) });
        const results: Array<{ version: string; rows?: ReturnType<typeof landedButYellow>; plan?: ReturnType<typeof evidencePlan> }> = [];
        let totalAdded = 0, totalSkipped = 0;
        for (const snapshot of snapshots) {
          const { version, items } = snapshot;
          const rows = landedButYellow(items, prs, { owner: opts.owner });
          const skippedMention = new Set(rows.flatMap((row) => row.prs.flatMap((pr) =>
            pr.basis === 'mention' ? [JSON.stringify([row.id, pr.number])] : []))).size;
          if (opts.open) totalSkipped += skippedMention;
          if (opts.open && !json) console.log(`— ${version} —`);
          if (opts.applyEvidence || opts.dryRun) {
            const plan = evidencePlan(rows);
            const log = json ? console.error : console.log;
            for (const { id, ref } of plan) {
              if (!opts.dryRun) (landedDeps.evidenceAdd ?? features.evidenceAdd)(id, version, ref, actor(), snapshot.released, snapshot.dev);
              log(`${opts.dryRun ? '·' : '✅'} ${id} 근거 ${ref}`);
            }
            const added = opts.dryRun ? 0 : plan.length;
            totalAdded += added;
            log(`붙임 ${added} · 건너뜀(언급만) ${skippedMention}`);
            if (!opts.open && !opts.dryRun) debug.log('release.checklist', 'evidence-synced', { added, skippedMention });
            results.push({ version, plan });
          } else {
            if (!json) printLandedRows(rows, items);
            results.push({ version, rows });
          }
        }
        stage('match', { n: results.reduce((sum, result) => sum + (result.rows?.length ?? result.plan?.length ?? 0), 0), versions: snapshots.length, prs: prs.length });
        if (opts.open) {
          if (opts.applyEvidence && !opts.dryRun) debug.log('release.checklist', 'evidence-synced', { versions: snapshots.map(({ version }) => version), added: totalAdded, skippedMention: totalSkipped });
          if (!json) console.log(`판 ${snapshots.length} · 붙임 합 ${totalAdded} · 건너뜀(언급만) 합 ${totalSkipped}`);
          else if (stopReason !== undefined) await writeStdoutJson(`${JSON.stringify({ results, stopReason, remainingVersions: snapshots.map(({ version }) => version), remainingWindows })}\n`);
          else await writeStdoutJson(`${JSON.stringify(results)}\n`);
        } else if (json) {
          const output = opts.applyEvidence || opts.dryRun ? results[0]!.plan : results[0]!.rows;
          await writeStdoutJson(`${JSON.stringify(stopReason === undefined ? output : { results, stopReason, remainingVersions: snapshots.map(({ version }) => version), remainingWindows })}\n`);
        }
        if (truncated) console.error('⚠ 병합 PR 400개 상한: 목록이 잘렸을 수 있다');
        if (stopReason !== undefined) console.error(`⚠ 병합 PR 조회 시간 상한 도달: 부분 결과 ${prs.length} · 남은 판 ${snapshots.map(({ version }) => version).join(' · ')} · 미조회 UTC 창 ${remainingWindows.length}(${remainingWindows.slice(0, 3).join(' · ')}${remainingWindows.length > 3 ? ' …' : ''})`);
      } catch (error) {
        console.error(`⛔ ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    });
  withContext(checklist.command('add <id> <title>').description('칸 추가')).option('--owner <owner>', '담당').option('--kind <kind>', 'screen = 다섯 화면 짝 칸 · 근거에 짝: PWA … · 데스크톱 … · 폴드 … · 아이폰 … · 아이패드 … 한 줄 · postpub = 발행 뒤 실측 칸 — 판 관문이 발행 전 판정에서 빼고 따로 센다 · code|ops|measure|decision|umbrella = 발사 분류')
    .option('--priority <priority>', 'P0|P1|P2').option('--deadline-version <v>', '마감 판').option('--predecessor <id...>', '선행 칸 id')
    .option('--ceo-minutes <minutes>', '대표 손 분량(분)').option('--ceo-date <date>', '대표 손 날짜 YYYY-MM-DD (없으면 판 착지일 KST)')
    .option('--accelerator', '가속 등급 — 다른 칸의 처리량을 올리는 칸(자율성·효율성·동시성). 생략하면 등급 없음')
    .option('--reserve', '예비 칸 — `eln work next` 는 로스터 칸이 하나도 집을 수 없을 때만 준다(CHECKLIST-RESERVE-MARKER · 근거 «[예비 …]» 대신). 생략하면 로스터 칸')
    .option('--allow-duplicate-id', '다른 판에 같은 id 가 있어도 경고 후 추가')
    .option('--strict', '대상 경로·완료 경계 경고가 있으면 저장 전 거부')
    .option('--made-by <machine>', 'The name of the machine that makes this cell. A person leaves it out')
    .option('--ref <path...>', '근거 문서 — 저장소 상대 경로[#절] (반복 가능)')
    .option('--body <text>', '내용 — 무엇·왜(제목 한 줄 밖의 본문)').option('--done <criterion>', '완료 판정식 — 무엇이 관측되면 끝인가').option('--source <quote>', '출처 — 요청 원문 또는 원 우편 id')
    .option('--contract <file>', 'Read a goal-contract@1 YAML file')
    .option('--security4 <class>', 'GOAL-CONTRACT-AT-REGISTRATION: --contract 없이 칸 문이 초안을 쓸 때의 security4 선언 — none|secret|authz|exec-approval|data-loss (추론하지 않는다 · 없으면 unknown = 착지 뒤 사후 보안 점수기 입력)')
    .option('--proof-universe <universe>', '완료 증명 우주(합성 E4) — test|ops-synthetic|sim · live 는 principles-lint 예외 줄이 있어야 한다').option('--proof-command <command>', '완료 증명 명령 — 그 우주에서 완료를 재는 한 줄')
    .action(async (id: string, title: string, opts: { madeBy?: string; body?: string; done?: string; source?: string; contract?: string; security4?: string; proofUniverse?: string; proofCommand?: string; ref?: string[]; owner?: string; kind?: string; priority?: string; deadlineVersion?: string; predecessor?: string[]; ceoMinutes?: string; ceoDate?: string; accelerator?: boolean; reserve?: boolean; allowDuplicateId?: boolean; strict?: boolean }, cmd: Command) => {
    const { version, json } = context(cmd);
    if (!mayWrite(cmd)) return;
    const { normalizeEvidenceCommandLines } = await import('../task-agent/evidence-command-normalize.js');
    const normalized = normalizeEvidenceCommandLines(title);
    if (opts.strict && normalized.unrecognized.length) throw new CliUserError(`완료 경계 증거 명령 정규화 불가: ${normalized.unrecognized.join(' · ')}`);
    title = normalized.text;
    for (const warning of normalized.warnings) console.error(`⚠ ${warning}`);
    const dispatchKind = opts.kind && !['screen', 'postpub'].includes(opts.kind) ? opts.kind as ChecklistDispatchKind : undefined;
    warnChecklistTargetPaths({ title, refs: opts.ref, dispatchKind }, opts.strict);
    const data = addItem(version, { origin: opts.madeBy?.trim() ? { by: 'generator', generator: opts.madeBy.trim(), purpose: 'work' } : { by: 'hand', via: 'cli' }, id, title, ...(opts.ref !== undefined ? { refs: opts.ref } : {}), ...(opts.owner !== undefined ? { owner: opts.owner } : {}), ...(opts.kind !== undefined && !dispatchKind ? { kind: opts.kind as ChecklistKind } : {}), ...(dispatchKind ? { dispatchKind } : {}), ...(opts.priority !== undefined ? { priority: opts.priority as PlacementPriority } : {}), ...(opts.deadlineVersion !== undefined ? { deadlineVersion: opts.deadlineVersion } : {}), ...(opts.predecessor !== undefined ? { predecessors: opts.predecessor } : {}), ...(opts.ceoMinutes !== undefined ? { ceoMinutes: ceoMinutes(opts.ceoMinutes) } : {}), ...(opts.ceoDate !== undefined ? { ceoDate: opts.ceoDate } : {}), ...(opts.accelerator ? { accelerator: true } : {}), ...(opts.reserve ? { reserve: true } : {}), ...(opts.body !== undefined ? { body: opts.body } : {}), ...(opts.done !== undefined ? { doneCriterion: opts.done } : {}), ...checklistContractOpt(opts), ...(doneProofOpt(opts) ? { doneProof: doneProofOpt(opts)! } : {}), ...(opts.source !== undefined ? { source: opts.source } : {}), ...(opts.security4 !== undefined ? { security4: security4Opt(opts.security4) } : {}) }, { allowDuplicateId: opts.allowDuplicateId });
    if (json) console.log(JSON.stringify(data)); else console.log(`✅ ${id} 추가`);
  });
  withContext(checklist.command('add-bulk').description('칸 여럿을 파일(JSONL 또는 마크다운 표)에서 한 트랜잭션으로 추가 · 모든 행을 먼저 검사하고 하나라도 틀리면 아무것도 안 쓴다'))
    .option('--contract <file>', 'Default goal-contract@1 YAML for rows without a contract')
    .option('--made-by <machine>', 'The name of the machine that makes these cells. A person leaves it out')
    .requiredOption('--file <path>', 'JSONL(한 줄에 객체 하나) 또는 | id | title | priority | owner | body | done | source | refs | deadline-version | accelerator | 마크다운 표')
    .option('--format <format>', 'jsonl|md (생략하면 첫 줄로 판별)').option('--dry-run', '계획만 출력하고 쓰지 않는다')
    .option('--allow-duplicate-id', '다른 판에 같은 id 가 있어도 추가')
    .action(async (opts: { madeBy?: string; file: string; format?: string; contract?: string; dryRun?: boolean; allowDuplicateId?: boolean }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (opts.format !== undefined && opts.format !== 'jsonl' && opts.format !== 'md') throw new CliUserError(`잘못된 형식: ${opts.format}`, 'jsonl|md');
      let text: string;
      try { text = readFileSync(opts.file, 'utf8'); } catch (error) { throw new CliUserError(`파일을 읽지 못했다: ${opts.file} (${error instanceof Error ? error.message : String(error)})`); }
      const defaults = checklistContractOpt(opts);
      const rows = parseChecklistBulkFile(text, opts.format as 'jsonl' | 'md' | undefined).map((row) => ({ ...defaults, ...row, origin: opts.madeBy?.trim() ? { by: 'generator' as const, generator: opts.madeBy.trim(), purpose: 'work' as const } : { by: 'hand' as const, via: 'cli' } }));
      if (!opts.dryRun && !mayWrite(cmd)) return;
      const result = addItems(version, rows, { allowDuplicateId: opts.allowDuplicateId, dryRun: opts.dryRun });
      if (json) console.log(JSON.stringify({ version: result.version, dryRun: result.dryRun, ok: result.errors.length === 0, added: result.added, joined: result.joined, errors: result.errors, copied: result.copied }));
      else if (result.errors.length) {
        for (const row of result.errors) console.error(`⛔ 행 ${row.row}${row.id ? ` ${row.id}` : ''}: ${row.errors.join(' · ')}`);
        console.error(`⛔ ${result.errors.length}행 오류 — 아무것도 쓰지 않았다 (${rows.length}행 중)`);
      } else {
        for (const item of result.added) console.log(`${result.dryRun ? '· 드라이런' : '✅'} ${item.id} ${item.priority ?? '-'} ${item.owner ?? '-'} · ${item.title}`);
        console.log(result.dryRun ? `· 드라이런 ${result.added.length}칸 → ${version} (쓰지 않음)` : `✅ 합계 ${result.added.length}칸 ${version} 추가`);
        for (const row of result.copied) console.log(`⚠ ${copiedRowLine(row)}`);
      }
      if (result.errors.length) process.exitCode = 1;
    });
  withContext(checklist.command('set <ids...>').description('칸 상태·근거·담당·처분 갱신 (여럿 가능 · 하나라도 틀리면 전부 취소)'))
    .option('--status <status>', 'green|yellow|red|done').option('--evidence <evidence>', '근거').option('--owner <owner>', '담당')
    .option('--disposition <disposition>', 'move|known-issue|block').option('--kind <kind>', 'screen = 다섯 화면 짝 칸 · 근거에 짝: PWA … · 데스크톱 … · 폴드 … · 아이폰 … · 아이패드 … 한 줄 · postpub = 발행 뒤 실측 칸 — 판 관문이 발행 전 판정에서 빼고 따로 센다 · code|ops|measure|decision|umbrella = 발사 분류')
    .option('--priority <priority>', 'P0|P1|P2').option('--deadline-version <v>', '마감 판').option('--predecessor <id...>', '선행 칸 id').option('--no-predecessor', '선행 칸 비우기(진짜 의존이 아니면 · CHECKLIST-PRED-CLEAR)')
    .option('--ceo-minutes <minutes>', '대표 손 분량(분)').option('--ceo-date <date>', '대표 손 날짜 YYYY-MM-DD')
    .option('--accelerator', '가속 등급 부여').option('--no-accelerator', '가속 등급 해제(기본은 없음)')
    .option('--reserve', '예비 칸 표시 — 로스터 칸이 없을 때만 `work next` 가 준다').option('--no-reserve', '예비 표시 해제(근거 «[예비 …]» 는 따로 지워야 한다 — 옛 표시 대체 읽기)')
    .option('--ref <path...>', '근거 문서 더하기 — 저장소 상대 경로[#절] (반복 가능 · 중복 제거)')
    .option('--body <text>', '내용 — 무엇·왜 (빈 문자열이면 지운다)').option('--done <criterion>', '완료 판정식 (빈 문자열이면 지운다)').option('--source <quote>', '출처 — 요청 원문 또는 원 우편 id (빈 문자열이면 지운다)')
    .option('--contract <file>', CONTRACT_OPTION_HELP)
    .option('--proof-universe <universe>', '완료 증명 우주(합성 E4) — test|ops-synthetic|sim · live 는 principles-lint 예외 줄이 있어야 한다').option('--proof-command <command>', '완료 증명 명령 — 그 우주에서 완료를 재는 한 줄')
    .option('--reason <reason>', REASON_OPTION_HELP)
    .action(async (ids: string[], opts: { body?: string; done?: string; source?: string; contract?: string; proofUniverse?: string; proofCommand?: string; reason?: string; ref?: string[]; status?: string; evidence?: string; owner?: string; disposition?: string; kind?: string; priority?: string; deadlineVersion?: string; predecessor?: string[] | false; ceoMinutes?: string; ceoDate?: string; accelerator?: boolean; reserve?: boolean }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (opts.status !== undefined && !['green', 'yellow', 'red', 'done'].includes(opts.status)) throw new CliUserError(`잘못된 상태: ${opts.status}`, 'green|yellow|red|done');
      if (opts.disposition !== undefined && !['move', 'known-issue', 'block'].includes(opts.disposition)) throw new CliUserError(`잘못된 처분: ${opts.disposition}`, 'move|known-issue|block');
      if (opts.contract === undefined && opts.proofUniverse === undefined && opts.proofCommand === undefined && opts.status === undefined && opts.evidence === undefined && opts.owner === undefined && opts.disposition === undefined && opts.kind === undefined && opts.priority === undefined && opts.deadlineVersion === undefined && opts.predecessor === undefined && opts.ceoMinutes === undefined && opts.ceoDate === undefined && opts.accelerator === undefined && opts.reserve === undefined && opts.ref === undefined && opts.body === undefined && opts.done === undefined && opts.source === undefined) throw new CliUserError(opts.reason !== undefined ? '--reason requires an option that changes the cell; nothing was written' : '갱신할 칸을 지정하라', '--ref · --body · --done · --proof-universe · --source · --status · --evidence · --owner · --disposition · --kind · --priority · --deadline-version · --predecessor · --ceo-minutes · --ceo-date · --accelerator · --no-accelerator · --reserve · --no-reserve 중 하나');
      // JUD-GREEN-CREDENTIAL: the same writer rule as the light leaf (judges JUD*/REVIEW* ⊕ OP — judging.yaml authority.green_writers);
      // this path used to allow OP/OPC only, so a judge seat signing through the full entry was refused.
      const { resolveChecklistWriter } = await import('./release-checklist-set-cli.js');
      const writer = await resolveChecklistWriter(opts.status);
      const track = process.env.ELANOUS_TRACK?.trim();
      const opSeat = !!track && (ownerMatches(track, 'OP') || ownerMatches(track, 'OPC'));
      if (opts.status === 'green' && !opSeat && !writer.verdict.allowed)
        throw new CliUserError('초록 판정은 판정자(JUD*·REVIEW*)·OP·OPC만 기록할 수 있다 — 판정국에 [GREEN-REQ]를 보내 판정을 요청하라', 'release checklist set <id> --evidence "[GREEN-REQ] …"');
      const writerBy = opts.status === 'green' && opSeat ? track! : writer.by;
      if (!mayWrite(cmd)) return;
      const dispatchKind = opts.kind && !['screen', 'postpub'].includes(opts.kind) ? opts.kind as ChecklistDispatchKind : undefined;
      // CHECKLIST-CONTRACT-AMEND: the amend options are parsed, guarded (a registered contract needs --reason) and reported by the
      // module the light leaf shares — the installed `eln` routes `set` to that leaf (cli-lazy-import.yaml release-set).
      const amend = prepareChecklistAmend(version, ids, opts);
      const data = setItems(version, ids, { origin: { by: 'hand', via: 'cli' }, ...(opts.ref !== undefined ? { refs: opts.ref } : {}), ...(opts.status !== undefined ? { status: opts.status as ChecklistStatus } : {}), ...(opts.evidence !== undefined ? { evidence: opts.evidence } : {}), ...(opts.owner !== undefined ? { owner: opts.owner } : {}), ...(opts.disposition !== undefined ? { disposition: opts.disposition as ChecklistDisposition } : {}), ...(opts.kind !== undefined && !dispatchKind ? { kind: opts.kind as ChecklistKind } : {}), ...(dispatchKind ? { dispatchKind } : {}), ...(opts.priority !== undefined ? { priority: opts.priority as PlacementPriority } : {}), ...(opts.deadlineVersion !== undefined ? { deadlineVersion: opts.deadlineVersion } : {}), ...(opts.predecessor !== undefined ? { predecessors: opts.predecessor === false ? [] : opts.predecessor } : {}), ...(opts.ceoMinutes !== undefined ? { ceoMinutes: ceoMinutes(opts.ceoMinutes) } : {}), ...(opts.ceoDate !== undefined ? { ceoDate: opts.ceoDate } : {}), ...(opts.accelerator !== undefined ? { accelerator: opts.accelerator ? true : null } : {}), ...(opts.reserve !== undefined ? { reserve: opts.reserve ? true : null } : {}), ...(opts.body !== undefined ? { body: opts.body.trim() ? opts.body : null } : {}), ...(opts.done !== undefined ? { doneCriterion: opts.done.trim() ? opts.done : null } : {}), ...amend.patch, ...(opts.source !== undefined ? { source: opts.source.trim() ? opts.source : null } : {}) }, writerBy);
      for (const id of ids) {
        const item = data.items.find((entry) => entry.id === id);
        const why = item?.kind === 'screen' && item.status === 'green' ? parityGap(item.evidence) : null;
        if (why) {
          console.error(`⚠ 짝: ${why} — 근거에 «짝: PWA … · 데스크톱 … · 폴드 … · 아이폰 … · 아이패드 …» 한 줄`);
          debug.log('release.checklist', 'parity-warning', { version, id, why });
        }
      }
      reportChecklistAmend(data, ids, amend);
      if (json) console.log(JSON.stringify(data)); else for (const id of ids) console.log(`✅ ${id} 갱신`);
    });
  withContext(checklist.command('claim <id>').description('칸의 단일 주인을 잡는다'))
    .requiredOption('--by <owner>', '잡을 자리 또는 하위 자리').option('--force', 'OP 승인으로 기존 주인을 바꾼다').option('--reason <reason>', 'OP 강제 재배정 사유')
    .action((id: string, opts: { by: string; force?: boolean; reason?: string }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (!mayWrite(cmd)) return;
      try {
        const claimant = process.env.ELANOUS_TRACK ? parseOwner(process.env.ELANOUS_TRACK).seat : 'unknown';
        assertManualSeatClaimOpenPrOwner(id, claimant, manualSeatClaimDeps, parseOwner(opts.by).seat);
      }
      catch (error) { throw new CliUserError(error instanceof Error ? error.message : String(error)); }
      const data = claimItem(version, id, opts.by, { force: opts.force, reason: opts.reason, actor: process.env.ELANOUS_TRACK || 'cli' });
      // CELL-CLAIM-BLOCKS-FLEET-PICK: another seat's live lease is kept — the line names it (a failed lease write already threw)
      const held = data.lease?.outcome === 'held' ? ` · 임대는 ${data.lease.holder} 가 잡고 있음(유지)` : '';
      if (json) console.log(JSON.stringify(data)); else console.log(`✅ ${id} 주인 ${opts.by}${held}`);
    });
  withContext(checklist.command('unassign <id>').alias('release').description('칸 담당을 명시적으로 해제한다 (빈 --owner 대신 사용 · 이미 비어 있으면 그대로 유지)'))
    .option('--reason <reason>', '담당 해제 사유')
    .action((id: string, opts: { reason?: string }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (!mayWrite(cmd)) return;
      const result = unassignItem(version, id, { actor: process.env.ELANOUS_TRACK || 'cli', reason: opts.reason });
      if (json) console.log(JSON.stringify({ ok: true, id: result.id, version: result.version, outcome: result.outcome, previousOwner: result.previousOwner, owner: result.owner, checklist: result.checklist }));
      else if (result.outcome === 'unassigned') console.log(`✅ ${id} 담당 해제 (이전 주인: ${result.previousOwner})`);
      else console.log(`· ${id} 이미 담당 없음 (변경 없음)`);
    });
  withContext(checklist.command('rm <id>').description('칸 삭제 — 계약·제목을 고치려고 rm → add 하지 말 것(근거·이력·임대가 끊긴다): set <id> --contract <file> --reason … · retitle <id> <제목>')).action((id: string, _opts: unknown, cmd: Command) => {
    const { version, json } = context(cmd);
    if (!mayWrite(cmd)) return;
    const data = removeItem(version, id, process.env.ELANOUS_TRACK || 'cli');
    if (json) console.log(JSON.stringify(data)); else console.log(`✅ ${id} 삭제`);
  });
  withContext(checklist.command('seed').description('마크다운 로드맵에서 빈 칸 들이기')).requiredOption('--from <file>', '로드맵 파일')
    .action((opts: { from: string }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (!mayWrite(cmd)) return;
      const data = seedFromRoadmap(version, readFileSync(opts.from, 'utf8'));
      if (json) console.log(JSON.stringify(data)); else console.log(`✅ ${version} ${data.items.length}칸`);
    });
  withContext(checklist.command('move <ids...>').description('칸(여럿 가능)을 한 트랜잭션으로 다른 판에 옮긴다 · 하나라도 틀리면 아무것도 안 옮긴다'))
    .requiredOption('--from <v>', '현재 판').requiredOption('--to <v>', '새 판').option('--reason <reason>', '이동 사유')
    .action((ids: string[], opts: { from: string; to: string; reason?: string }, cmd: Command) => {
      const { codenames, json } = context(cmd);
      const from = checklistVersion(opts.from, codenames), to = checklistVersion(opts.to, codenames);
      if (!opts.reason?.trim()) throw new CliUserError('이동 이유가 필요하다');
      if (!mayWrite(cmd)) return;
      if (actor() === 'cli') {
        // No seat identity (ELANOUS_TRACK unset): keep the plain move so seat sessions without the variable still work, but say so.
        console.error('⚠ 자리 신원 없음(ELANOUS_TRACK 미설정) — 자리 규칙(자기 칸 · 다음 판 · 용량) 검사 없이 옮긴다');
        debug.log('release.placement', 'anonymous-move', ids.length === 1 ? { id: ids[0], from, to } : { ids, from, to });
        features.moveMany(ids, from, to, actor(), undefined, undefined, opts.reason);
      } else if (actor() !== 'OP') {
        const schedules = listSchedules(scheduleLedgerRoot());
        if (ids.length === 1) seatMove(ids[0]!, from, to, actor(), opts.reason, { schedules });
        else seatMoveMany(ids, from, to, actor(), opts.reason, { schedules });
      } else features.moveMany(ids, from, to, actor(), undefined, undefined, opts.reason);
      if (json) console.log(JSON.stringify(listChecklist(to)));
      else {
        for (const id of ids) console.log(`✅ ${id} ${from} → ${to}`);
        if (ids.length > 1) console.log(`✅ 합계 ${ids.length}칸 ${from} → ${to}`);
      }
    });
  withContext(checklist.command('rows <id>').description('Rewrite the edge and the event of one cell after a model of another company checked them, or decide the word «unknown» of a core row by its changed lines, or raise the word of a cell to a stricter one, or say which real run a cell that asks for one waits for'))
    .option('--file <file>', 'JSON: expected (the contract that was read), edge (or noEdge: why the text before the work names no boundary; an ordinary cell also needs boundary: "none" from the checker), event, leaving, author, checker, verdict, why · or for the word «unknown»: expected, row, read (pull requests), writer and checker, each {brain, conversation, word, lines: [{pr, line}], why} · or for the real run a cell asks for: expected, live [{kind, event, seen}], writer {brain, conversation, why}, checker {brain, conversation, why, verdict, promise} · or for a stricter word: expected, raise (secret, authz, exec-approval, data-loss), why').option('--undo', 'Put back the contract from before the last rewrite')
    .action(async (id: string, opts: { file?: string; undo?: boolean }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (Boolean(opts.file) === Boolean(opts.undo)) throw new CliUserError('Give --file or --undo', 'eln release checklist rows <id> --file <file>');
      const { amendRows, undoRows } = await import('../release-loop/amend-rows.js');
      let input: Record<string, unknown> = {};
      if (opts.file) try { input = JSON.parse(readFileSync(opts.file, 'utf8')) as Record<string, unknown>; }
        catch (error) { throw new CliUserError(`${opts.file} cannot be read: ${error instanceof Error ? error.message : String(error)}`); }
      const deciding = 'row' in input, real = 'live' in input, raising = 'raise' in input;
      const absent = opts.file ? raising ? ['expected', 'raise', 'why'].filter(k => !input[k]) : deciding || real ? ['expected', ...(real ? ['live'] : ['row', 'read']), 'writer', 'checker'].filter(k => !input[k]) : ['expected', input.noEdge ? 'noEdge' : 'edge', 'event', 'leaving', 'author', 'checker', 'verdict'].filter(k => !input[k]) : [];
      if (absent.length) throw new CliUserError(`${opts.file} has no ${absent.join(', ')}`);
      if (!mayWrite(cmd)) return;
      const by = process.env.ELANOUS_TRACK || 'cli';
      const contract = opts.undo ? undoRows(version, id, by)
        : raising ? await import('../release-loop/amend-word.js').then(m => m.raiseWord({ ...input, version, id } as unknown as Parameters<typeof m.raiseWord>[0], by))
        : deciding ? await import('../release-loop/amend-word.js').then(m => m.amendWord({ ...input, version, id } as unknown as Parameters<typeof m.amendWord>[0], by, m.changedLinesIn(process.cwd())))
        : real ? await import('../release-loop/amend-live.js').then(m => m.amendLive({ ...input, version, id } as unknown as Parameters<typeof m.amendLive>[0], by))
        : amendRows({ why: '', ...input, version, id } as unknown as Parameters<typeof amendRows>[0], by);
      if (json) console.log(JSON.stringify({ version, id, undone: Boolean(opts.undo), contract }));
      else console.log(`✅ ${id} · ${opts.undo ? 'old rows are back' : 'new rows written'}\n  edge: ${contract.edges[0]?.case ?? contract.fault_without_edge ?? '-'}\n  event: ${contract.universe?.[0]?.event ?? '-'}${deciding ? `\n  word of ${String(input.row)}: ${contract.core.find(r => r.id === input.row)?.security4 ?? '-'}` : ''}${Array.isArray(contract.live_proof) ? contract.live_proof.map(p => `\n  real run: ${p.kind}: ${p.what}`).join('') : ''}`);
    });
  withContext(checklist.command('red-before').description('Take «it was red before the change» out of the contracts of cells that repair no recorded red; every other word stays'))
    .requiredOption('--file <file>', 'JSON lines, one cell each: v, cell, contract (mark of the contract that was read), rows [{row, before, after}]')
    .option('--reason <reason>', 'who decided it; it stands in the history of each cell').option('--dry-run', 'Say what would change, write nothing').option('--undo', 'Put back the contracts this command changed')
    .option('--portion <n>', 'cells in one write of the board', '200').option('--limit <n>', 'stop after so many cells of the file')
    .action(async (opts: { file: string; reason?: string; dryRun?: boolean; undo?: boolean; portion: string; limit?: string }, cmd: Command) => {
      const { json } = context(cmd);
      const { takeOutRedBefore } = await import('../release-loop/checklist.js');
      const portion = Number(opts.portion), limit = opts.limit === undefined ? Infinity : Number(opts.limit);
      if (!Number.isInteger(portion) || portion < 1 || !(limit >= 1)) throw new CliUserError('--portion and --limit are whole numbers from 1');
      type Line = Parameters<typeof takeOutRedBefore>[1][number] & { v: string };
      let lines: Line[];
      try { lines = readFileSync(opts.file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Line).slice(0, limit); }
        catch (error) { throw new CliUserError(`${opts.file} cannot be read: ${error instanceof Error ? error.message : String(error)}`); }
      if (!opts.dryRun && !mayWrite(cmd)) return;
      const total = { cells: 0, rows: 0, skipped: [] as { cell: string; why: string }[] };
      for (const board of new Set(lines.map(line => line.v))) {
        const mine = lines.filter(line => line.v === board);
        for (let at = 0; at < mine.length; at += portion) {
          const part = takeOutRedBefore(board, mine.slice(at, at + portion), process.env.ELANOUS_TRACK || 'cli', { reason: opts.reason ?? '', dryRun: !!opts.dryRun || undefined, undo: !!opts.undo || undefined });
          total.cells += part.changed.length; total.rows += part.rows; total.skipped.push(...part.skipped);
          if (!json) console.log(`${board} ${at + 1}-${Math.min(at + portion, mine.length)}: ${part.changed.length} cells, ${part.rows} rows${part.skipped.length ? `, ${part.skipped.length} left as they are` : ''}`);
        }
      }
      if (json) console.log(JSON.stringify({ dryRun: Boolean(opts.dryRun), undo: Boolean(opts.undo), ...total }));
      else {
        for (const skip of total.skipped.slice(0, 20)) console.log(`  ${skip.cell}: ${skip.why}`);
        console.log(`${opts.dryRun ? 'would change' : opts.undo ? 'put back' : 'changed'} ${total.cells} cells, ${total.rows} rows · left ${total.skipped.length}`);
      }
    });
  withContext(checklist.command('fault-gone').description('Close cells of a failing test that passes on main again without a repair: done, never green'))
    .requiredOption('--file <file>', 'JSON lines, one test file each: file, main, cases {case: pass|fail}, host; two servers are needed for a cell')
    .option('--read <cell...>', 'Confirm you read changed expected values for these cells')
    .option('--read-note <text>', 'Only for OP and DIRECTOR: what the sensitive word in the --read cells means; goes into their evidence with the name of the seat')
    .option('--dry-run', 'Say what would be closed')
    .action(async (opts: { file: string; read?: string[]; readNote?: string; dryRun?: boolean }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (opts.readNote !== undefined && (!opts.readNote.trim() || !opts.read?.length)) throw new CliUserError('--read-note says what the word in the cells of --read means: give both');
      const reader = opts.readNote === undefined ? undefined : (await (await import('./release-checklist-set-cli.js')).resolveChecklistWriter('green')).by;
      if (reader !== undefined && !isOpFaceSeat(reader)) throw new CliUserError(`--read-note refused for ${reader}: only OP or DIRECTOR reads a cell about a secret, money, a login or a deletion`);
      const { closeGoneFaults, readTestReadings } = await import('../release-loop/fault-gone.js');
      const readings = readTestReadings(readFileSync(opts.file, 'utf8'));
      if (!opts.dryRun && !mayWrite(cmd)) return;
      const { readLedger } = await import('../kit/fleet-conductor/graph-nodes.js'), { elanousStateRoot } = await import('../autopilot/state-paths.js');
      const goals = readLedger({ dir: join(elanousStateRoot(), 'loop-agents', 'fleet-conductor') }).goals;
      const said = closeGoneFaults(version, readings, { repo: process.cwd(), repairOf: id => goals[id]?.pr ?? undefined, dryRun: !!opts.dryRun, now: () => new Date(), read: opts.read, ...(reader === undefined ? {} : { readNote: { seat: reader, text: opts.readNote! } }) });
      for (const row of said) console.log(json ? JSON.stringify(row) : `${row.cell} ${row.closed ? 'done' : 'open'}: ${row.why}`);
    });
  withContext(checklist.command('test-renamed').description('Close cells of a failing test that a landing gave a new name or replaced by another test: done, never green'))
    .requiredOption('--file <file>', 'JSON lines: {cell, pr, readers: two of {brain, conversation, word: renamed|replaced, successor, line}}')
    .option('--dry-run', 'Say what would be closed')
    .action(async (opts: { file: string; dryRun?: boolean }, cmd: Command) => {
      const { version, json } = context(cmd);
      const { closeRenamedTests, readNewNames } = await import('../release-loop/renamed-tests.js');
      const names = readNewNames(readFileSync(opts.file, 'utf8'));
      if (!opts.dryRun && !mayWrite(cmd)) return;
      for (const row of closeRenamedTests(version, names, { repo: process.cwd(), dryRun: !!opts.dryRun, now: () => new Date() })) console.log(json ? JSON.stringify(row) : `${row.cell} ${row.closed ? 'done' : 'open'}: ${row.why}`);
    });
  withContext(checklist.command('fold-mail').description('End cells that were made of one letter each, of a failure record that only says «this waits», of the order to write a scene that passes on main, of the repair of a pull request that has landed or was closed, of a review finding that a passed scene shows gone on main, of a cause in a file that the last nightly run of main ran green, that a writer made which has ended, or whose place another open cell has taken: done, never green · into the cell it is about, or as past'))
    .requiredOption('--file <file>', 'JSON lines: {cell, into, why}, {cell, past: true, why} or, for the order of a scene, {cell, into, why, run: {scene, main, host, passed}} or, for a cell written anew, {cell, into, replaced: true, why, on?: <a later version that holds into>}')
    .option('--limit <n>', 'At most this many cells')
    .option('--dry-run', 'Say what would be ended')
    .action(async (opts: { file: string; limit?: string; dryRun?: boolean }, cmd: Command) => {
      const { version, json } = context(cmd);
      const { foldMailCells, readFolds } = await import('../release-loop/fold-mail.js');
      const folds = readFolds(readFileSync(opts.file, 'utf8')), limit = opts.limit === undefined ? folds.length : Number(opts.limit);
      if (!Number.isSafeInteger(limit) || limit < 1) throw new CliUserError('--limit is a whole number of cells');
      if (!opts.dryRun && !mayWrite(cmd)) return;
      const { failures } = await import('../kit/failure-inbox/index.js');
      const { sceneModule } = await import('../kit/requirement-judge/sim-evidence-scenes.js'), { gitAt } = await import('../git-fs/smart-run.js'), { hostname } = await import('node:os');
      const git = gitAt(process.cwd());
      const { readMainNight } = await import('../kit/gate-desk/main-says.js'), night = readMainNight(effectiveInstanceRoot(), process.cwd(), Date.now(), 48);
      const onMain = (scene: string, commit: string) => {
        const path = sceneModule(scene.split('/')[0], scene.split('/').slice(1).join('/')), blob = (at: string) => git(['rev-parse', '--verify', `${at}:${path}`]);
        if (!path || git(['merge-base', '--is-ancestor', commit, 'origin/main']).status !== 0) return 'not on main' as const;
        const now = blob('origin/main'), then = blob(commit);
        return now.status !== 0 || then.status !== 0 ? 'not on main' as const : now.stdout.trim() === then.stdout.trim() ? 'same' as const : 'changed' as const;
      };
      const { resolveGhTarget, liveGhTargetDeps, ghJson } = await import('../steward/space/sources.js');
      const prs = new Map<number, 'OPEN' | 'CLOSED' | 'MERGED' | null>();
      const prNow = (pr: number) => {
        if (!prs.has(pr)) try { prs.set(pr, (ghJson(['pr', 'view', String(pr), '--json', 'state'], resolveGhTarget(undefined, liveGhTargetDeps()), 15_000) as { state?: 'OPEN' | 'CLOSED' | 'MERGED' }).state ?? null); } catch { prs.set(pr, null); }
        return prs.get(pr)!;
      };
      const { listOpenCellPullRequests } = await import('./release-manual-seat-claim.js'), { bodiesAtWork } = await import('../kit/fleet-conductor/at-work.js');
      const openPrs = (cell: string) => { try { return listOpenCellPullRequests(cell).map(pr => pr.number); } catch { return null; } };
      const working = folds.some(f => f.replaced) ? bodiesAtWork(effectiveInstanceRoot()) : null, atWork = (cell: string) => working && (working.get(cell) ?? '');
      const said = foldMailCells(version, folds, { by: process.env.ELANOUS_TRACK || 'cli', limit, dryRun: !!opts.dryRun, now: () => new Date(), records: () => failures(), onMain, prNow, here: hostname(), mainNight: () => night, openPrs, atWork });
      for (const row of said) console.log(json ? JSON.stringify(row) : `${row.cell} ${row.folded ? 'done' : 'open'}: ${row.why}`);
    });
  withContext(checklist.command('retitle <id> <title>').description('칸 제목 수정')).option('--strict', '대상 경로·완료 경계 경고가 있으면 저장 전 거부').action(async (id: string, title: string, opts: { strict?: boolean }, cmd: Command) => {
    const { version, json } = context(cmd);
    if (!mayWrite(cmd)) return;
    const { normalizeEvidenceCommandLines } = await import('../task-agent/evidence-command-normalize.js');
    const normalized = normalizeEvidenceCommandLines(title);
    if (opts.strict && normalized.unrecognized.length) throw new CliUserError(`완료 경계 증거 명령 정규화 불가: ${normalized.unrecognized.join(' · ')}`);
    title = normalized.text;
    for (const warning of normalized.warnings) console.error(`⚠ ${warning}`);
    const snapshot = listChecklist(version);
    const item = snapshot.items.find((entry) => entry.id === id);
    if (!opts.strict) warnChecklistTargetPaths({ title, evidence: item?.evidence, refs: item?.refs, dispatchKind: item?.dispatchKind });
    // PRINCIPLES-LINT cell door: a retitled cell is judged as it stands (owner · live-wait class · E4 proof)
    if (item) cellDoor({ ...item, origin: { by: 'hand', via: 'cli' }, existingCard: true }, 'set');
    features.retitle(id, title, actor(), snapshot.released, snapshot.dev, opts.strict
      ? (affected) => warnChecklistTargetPaths({ title, evidence: affected.evidence, refs: affected.refs, dispatchKind: affected.dispatchKind }, true)
      : undefined);
    if (json) console.log(JSON.stringify(listChecklist(version))); else console.log(`✅ ${id} 제목 수정`);
  });
  withContext(checklist.command('rename <old> <new>').description('Rename a cell id in one transaction (preserves history, PR links, and predecessors)'))
    .action((oldId: string, newId: string, _opts: unknown, cmd: Command) => {
      const { json } = context(cmd);
      if (!mayWrite(cmd)) return;
      const result = features.rename(oldId, newId, actor());
      if (json) console.log(JSON.stringify({ ok: true, ...result }));
      else console.log(`✅ renamed ${result.from} → ${result.to} (boards: ${result.versions.join(', ') || 'none'}, predecessors updated: ${result.updatedPredecessors})`);
    });
  // GOAL-CONTRACT-AT-REGISTRATION: the board's yellow contractless code cells → a draft contract (--apply writes it through the
  // checklist's own set door) or needs-contract with its reason · the BRD queue file is rewritten every run (src/kit/contract-intake)
  withContext(checklist.command('contract-intake').description('계약 없는 노랑 code 칸 → 계약 초안(--apply 로 붙임) 또는 needs-contract(사유) · BRD 대기열 파일 갱신 · --undo 로 그 쓰기만 되돌림'))
    .option('--cell <id...>', '이 칸만').option('--security4 <class>', '초안의 security4 선언(추론 없음) — none|secret|authz|exec-approval|data-loss · 없으면 unknown(착지 뒤 사후 보안 점수기가 점수)')
    .option('--apply', '초안을 칸에 붙인다(set 문 · 칸 문 검사를 그대로 통과 · undo 행 먼저)').option('--max <n>', '한 번에 붙이는 최대 칸 수', '30')
    .option('--undo', '--cell 의 intake 쓰기를 undo 행대로 되돌린다(그 뒤 계약이 바뀐 칸은 건드리지 않음)')
    .option('--e4-command', '계약 있는 노랑 칸 중 E4 명령이 풀리지 않는 칸 → 계약 증명 행(등록 장면·있는 시험 파일)에서 명령 도출해 doneProof 로(장면 미등록이면 그대로)')
    .action(async (opts: { cell?: string[]; security4?: string; apply?: boolean; max: string; undo?: boolean; e4Command?: boolean }, cmd: Command) => {
      const { version, json } = context(cmd);
      const max = Number(opts.max);
      if (!Number.isSafeInteger(max) || max < 0) throw new CliUserError('--max 는 0 이상의 정수');
      if (opts.e4Command) {
        // JUDGE-E4-COMMAND-FROM-CONTRACT: the judge butler reads doneProof only — the derivation is this door's (src/kit/contract-intake/e4-command)
        if (opts.security4 !== undefined) throw new CliUserError('--e4-command 는 --security4 와 같이 쓰지 않는다');
        if (opts.undo && (!opts.cell?.length || opts.apply)) throw new CliUserError('--undo 는 --cell <id...> 와 함께 (--apply 와 같이 쓰지 않는다)');
        if ((opts.apply || opts.undo) && !mayWrite(cmd)) return;
        const { runE4Command, formatE4Command } = await import('../kit/contract-intake/e4-command.js');
        // test files are checked in the tree the E4 run executes (its commit · package checkout or HQ bare repo), not the install
        const { evidenceTreeHas } = await import('./release-checklist-read-cli.js');
        const exists = evidenceTreeHas(resolve(import.meta.dir, '../..'));
        const out = runE4Command({
          version, items: listChecklist(version).items, stateRoot: effectiveInstanceRoot(), actor: actor(), now: new Date(),
          ...(opts.cell?.length ? { cells: opts.cell } : {}), apply: !!opts.apply, undo: !!opts.undo, max,
          exists,
          read: id => listChecklist(version).items.find(i => i.id === id),
          set: (id, patch) => { setItems(version, [id], { ...patch, reason: opts.undo ? 'e4-command undo' : 'e4-command from contract' } as Parameters<typeof setItems>[2], actor()); },
        });
        if (json) console.log(JSON.stringify(out)); else console.log(formatE4Command(out));
        if (out.exitCode) process.exitCode = out.exitCode;
        return;
      }
      // a declaration other than unknown names its cells — never one declared class over the whole board
      if (opts.apply && opts.security4 !== undefined && opts.security4 !== 'unknown' && !opts.cell?.length) throw new CliUserError('--security4 <class>(unknown 외) 는 --cell <id...> 와 함께', 'security4 는 칸마다 선언한다 — 판 전체에 하나를 붙이지 않는다');
      if (opts.undo && (!opts.cell?.length || opts.apply)) throw new CliUserError('--undo 는 --cell <id...> 와 함께 (--apply 와 같이 쓰지 않는다)');
      const security4 = opts.security4 === undefined ? undefined : security4Opt(opts.security4);
      if ((opts.apply || opts.undo) && !mayWrite(cmd)) return;
      const { runContractIntake, formatContractIntake } = await import('../kit/contract-intake/draft.js');
      const { loadCellDoorPolicy } = await import('../kit/cell-door/index.js');
      const out = runContractIntake({
        version, items: listChecklist(version).items, policy: loadCellDoorPolicy(), stateRoot: effectiveInstanceRoot(), actor: actor(), now: new Date(),
        ...(opts.cell?.length ? { cells: opts.cell } : {}), ...(security4 ? { security4 } : {}), apply: !!opts.apply, undo: !!opts.undo, max,
        read: id => listChecklist(version).items.find(i => i.id === id),
        set: (id, patch) => {
          // the undo write carries no origin (it restores the cell as it was — the door judges it as the stored cell, not a new done-when)
          setItems(version, [id], { ...(opts.undo ? {} : { origin: { by: 'hand' as const, via: 'contract-intake' } }), ...patch, reason: opts.undo ? 'contract-intake undo' : 'contract-intake draft' } as Parameters<typeof setItems>[2], actor());
        },
      });
      if (json) console.log(JSON.stringify(out)); else console.log(formatContractIntake(out));
      // a refused write is a failure in either output form
      if (out.exitCode) process.exitCode = out.exitCode;
    });
  withContext(checklist.command('skip-note <id> <reason>').description('디스패처 건너뜀 사유를 칸 근거에 중복 없이 기록'))
    .requiredOption('--expected-title <title>', '검사한 칸 제목; 바뀐 제목이면 기록하지 않는다')
    .requiredOption('--by <actor>', '실제 기록 주체(디스패처 자리)')
    .action((id: string, reason: string, opts: { expectedTitle: string; by: string }, cmd: Command) => {
      const { version, json } = context(cmd);
      if (!mayWrite(cmd)) return;
      const data = noteDispatchSkip(version, id, reason, opts.expectedTitle, opts.by);
      if (json) console.log(JSON.stringify(data)); else console.log(`✅ ${id} 건너뜀 근거 확인`);
    });
  const evidence = checklist.commands.find((command) => command.name() === 'evidence')!;
  withContext(evidence.command('add <id> <ref>').description('근거 참조 추가')).action((id: string, ref: string, _opts: unknown, cmd: Command) => {
      const { version, json } = context(cmd);
      if (!mayWrite(cmd)) return;
      const snapshot = listChecklist(version);
      features.evidenceAdd(id, version, ref, actor(), snapshot.released, snapshot.dev);
    if (json) console.log(JSON.stringify(features.history(id).map(decodeClaimHistoryEntry))); else console.log(`✅ ${id} 근거 ${ref}`);
  });
  checklist.command('makers').description('Who made the cells of the last hours, and what became of them').option('--hours <n>', 'how far back', '24').option('--refused', 'the cells that the door turned away, one by one').option('--json', '결과 JSON')
    .action((opts: { hours: string; refused?: boolean }, cmd: Command) => {
      const { json } = cmd.optsWithGlobals<{ json?: boolean }>(), hours = Number(opts.hours);
      if (!(hours > 0)) throw new CliUserError(`--hours is no number of hours: ${opts.hours}`);
      if (opts.refused) {
        const away = features.machineRefusals(new Date(Date.now() - hours * 3_600_000).toISOString());
        console.log(json ? JSON.stringify({ hours, rows: away }) : away.map(r => `${r.maker}\t${r.id}\t×${r.times}\t${r.why.split('\n')[0]}`).join('\n') || 'no cell was refused');
        return;
      }
      const now = Date.now(), rows = features.makerCounts(new Date(now - hours * 3_600_000).toISOString(), new Date(now).toISOString());
      if (json) { console.log(JSON.stringify({ hours, rows })); return; }
      console.log('made\tgreen\tdone\topen\trefused\tmaker');
      for (const r of rows) console.log(`${r.made}\t${r.green}\t${r.done}\t${r.open}\t${r.refused}\t${r.maker}`);
    });
  withContext(checklist.command('holes [cell]')).description('What the scenes of the cells do not look at yet, word for word')
    .action(async (cell: string | undefined, _opts: unknown, cmd: Command) => {
      const { version, json } = context(cmd), { openHoles, readProofRecords } = await import('../kit/cell-proof/index.js'), { undoStoreRoot } = await import('../kit/undo-records/store.js');
      const status = new Map(listChecklist(version).items.map(i => [i.id, i.status]));
      const rows = openHoles(readProofRecords(undoStoreRoot())).filter(r => !cell || r.cell === cell).map(r => ({ ...r, status: status.get(r.cell) ?? 'not on this board' }));
      if (json) { console.log(JSON.stringify(rows)); return; }
      for (const r of rows) for (const h of r.holes) console.log(`${r.cell}\t${r.status}\t${h.row}: ${h.text.replace(/\s+/gu, ' ')}`);
      console.log(`${rows.reduce((n, r) => n + r.holes.length, 0)} open in ${rows.length} cells`);
    });
  withContext(checklist.command('history <id>').description('칸의 판 이동·변경 이력')).action((id: string, _opts: unknown, cmd: Command) => {
    const { json } = context(cmd);
    const rows = features.history(id).map(decodeClaimHistoryEntry);
    const info = features.details(id);
    if (!rows.length && !info) {
      const renamed = features.renamedTo(id);
      if (renamed) {
        if (json) console.log(JSON.stringify({ id, status: 'renamed', renamedTo: renamed.newId, renamedAt: renamed.renamedAt, renamedBy: renamed.renamedBy, message: `renamed → ${renamed.newId}` }));
        else console.log(`renamed → ${renamed.newId} (${renamed.renamedAt} ${renamed.renamedBy})`);
        return;
      }
    }
    if (json) { console.log(JSON.stringify(rows)); return; }
    if (info) {
      console.log(`${info.id} · ${info.title} · 담당 ${info.owner ?? '-'} · 종류 ${info.kind ?? '-'} · 처음 ${info.createdAt}`);
      for (const ev of info.evidence) console.log(`  근거 ${ev.version} ${ev.ref} (${ev.at} ${ev.by})`);
    }
    for (const row of rows) console.log(`${row.at} ${row.version} ${row.by} ${row.field}: ${JSON.stringify(row.from)} → ${JSON.stringify(row.to)}${row.reason ? ` · reason: ${row.reason}` : ''}`);
  });
  withContext(checklist.command('export').description('SQLite 에서 checklist.json 스냅샷 생성')).action((_opts: unknown, cmd: Command) => {
    const { version, json } = context(cmd);
    if (!mayWrite(cmd)) return;
    const snapshot = listChecklist(version);
    features.exportJson(version, snapshot.released, snapshot.dev);
    if (json) console.log(JSON.stringify(listChecklist(version))); else console.log(`✅ ${version} checklist.json 내보냄`);
  });
  release.command('prepare')
    .description('깨끗한 원본 → 공개본 → 공개 저장소 이력 위 커밋 → PWA → 묶음·체크섬 → 로컬 끝까지 (네트워크 쓰기 없음)')
    .requiredOption('--version <x.y.z>', 'package.json 과 같은 버전(먼저 버전 PR 을 착지)')
    .option('--source <ref>', '원본 ref', 'origin/main')
    .option('--out <dir>', '산출 폴더(비어 있어야 한다 · 기본 임시 폴더)')
    .option('--notes-from <ref>', '변경 기록 초안의 시작 ref(직전 릴리스의 원본 커밋)')
    .option('--skip-e2e', '지원 중단 — A158 설치/Nexus 첫 실행은 필수이며 이 옵션은 오류를 반환한다')
    .option('--public-repo <owner/name>', '공개 저장소', DEFAULT_PUBLIC_REPO)
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { version: string; source: string; out?: string; notesFrom?: string; skipE2e?: boolean; publicRepo: string; json?: boolean }) => {
      await jsonAction(o.json, async (log) => ({ manifest: await prepareRelease({ version: o.version, source: o.source, out: o.out, notesFrom: o.notesFrom, skipE2e: o.skipE2e, publicRepo: o.publicRepo, log }) }), (r) => !r.manifest.e2e.ran || r.manifest.e2e.ok === true);
    });
  release.command('yank')
    .description('릴리스 내리기 — pre-release 로 강등 ⊕ Latest 를 직전 정식 판으로(자산은 남김 · --undo 로 되돌림). --yes 없으면 보기만')
    .requiredOption('--version <x.y.z>', '내릴 판')
    .option('--undo', '내린 판을 되돌린다(정식 판 ⊕ Latest)')
    .option('--public-repo <owner/name>', '공개 저장소', DEFAULT_PUBLIC_REPO)
    .option('--yes', '실제로 바꾼다')
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { version: string; undo?: boolean; publicRepo: string; yes?: boolean; json?: boolean }) => {
      await jsonAction(o.json, (log) => yankRelease({ version: o.version, undo: o.undo, publicRepo: o.publicRepo, yes: o.yes, log }), (r) => !r.applied || r.propagated !== false);
    });
  release.command('publish')
    .description('Irreversible. Push the public repository and publish the GitHub release and npm package. Preview without --yes.')
    .requiredOption('--dir <dir>', 'prepare 산출 폴더')
    .requiredOption('--notes-file <file>', '공개용 릴리스 본문(내부 PR 번호·트랙 표식 없이)')
    .option('--yes', '실제로 공개한다')
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { dir: string; notesFile: string; yes?: boolean; json?: boolean }) => {
      // The release graph publishes npm in its next node.
      let graphPublish = false;
      await jsonAction(o.json, async (log) => {
        graphPublish = isReleaseGraphNode('publish');
        const opts = { dir: o.dir, notesFile: o.notesFile, yes: o.yes, log };
        const r = await (graphPublish ? publishRelease(opts) : publishManualRelease(opts));
        const m = readManifest(o.dir);
        return { ...r, tag: m.tag, publicRepo: m.publicRepo, publicCommit: m.publicCommit, assets: [...new Set([...m.files.map((f) => f.name), 'SHA256SUMS'])].map((name) => join(m.distDir, name)) };
      }, (r) => graphPublish || manualPublishSucceeded(r));
    });
  release.command('tag')
    .description('이미 발행된 판의 내부 원본 커밋에 주석 태그를 달고 origin 에 push. --yes 없으면 계획만')
    .requiredOption('--version <x.y.z>', '이미 발행된 판')
    .requiredOption('--source <commit>', '내부 원본 커밋 SHA')
    .option('--yes', '태그를 실제로 만든다')
    .action(async (o: { version: string; source: string; yes?: boolean }) => {
      await jsonAction(undefined, (log) => tagRelease({ ...o, log }), () => true);
    });
  release.command('verify')
    .description('공개 주소로 끝까지 — 깨끗한 임시 홈에서 설치 → --version → self-update → 제거')
    .option('--version <x.y.z>', 'Verify a specific version on npm and GitHub. Defaults to the latest GitHub release.')
    .option('--public-repo <owner/name>', '공개 저장소', DEFAULT_PUBLIC_REPO)
    .option('--docs-result <path>', 'release graph docs 단계 결과 JSON 경로')
    .option('--defer-notes-check', '노트 페이지 확인을 docs 배포 후 별도 단계로 미룸')
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { version?: string; publicRepo: string; docsResult?: string; deferNotesCheck?: boolean; json?: boolean }) => {
      // DESKTOP-GATE-RESPECT-VERIFY-SOFTFAIL — in the release graph, leave the failure causes in the step receipt so the
      // desktop tail can tell a verify flake (advisory) from a broken public CLI release (blocks the installers).
      const receipt = process.env.ELANOUS_RELEASE_STEP_RECEIPT; // = RELEASE_STEP_RECEIPT_ENV (release-graph-exec · set per step)
      const writeReceipt = (value: { ok: boolean; causes: string[] }) => {
        if (!receipt) return;
        try { writeFileSync(receipt, `${JSON.stringify(value)}\n`); } catch { /* the verify verdict stays the exit code */ }
      };
      let installedVersion: string | null = null;
      await jsonAction(o.json, async (log) => {
        try {
          const r = await verifyRelease({ version: o.version, publicRepo: o.publicRepo, docsResultPath: o.docsResult, deferNotesCheck: o.deferNotesCheck, log,
            requireNpmPublished: o.version !== undefined && !isReleaseGraphNode('verify'),
            onInstalledVersion: (v) => { installedVersion = v; },
          });
          writeReceipt({ ok: r.ok, causes: verifyFailureCauses({ ...r, expectedVersion: o.version, installedVersion }) });
          return r;
        } catch (error) {
          // A probe that throws after the version was read keeps an observed identity mismatch (cli-version).
          writeReceipt({ ok: false, causes: ['verify-error', ...verifyFailureCauses({ ok: true, expectedVersion: o.version, installedVersion })] });
          throw error;
        }
      }, (r) => r.ok);
    });
  release.command('notes')
    .description('두 ref 사이 착지로 변경 기록 초안(공개 전에 다듬는다)')
    .option('--from <ref>', '시작 ref')
    .option('--to <ref>', '끝 ref')
    .option('--stage-version <v>', '발행 그래프에서 공개용 본문을 생성·검사할 판')
    .option('--out <file>', '발행 그래프에서 검사한 본문을 기록할 파일')
    .action(async (o: { from?: string; to?: string; stageVersion?: string; out?: string }) => {
      if (o.stageVersion) {
        if (!o.out || !o.to) throw new Error('release notes: --stage-version requires --out and --to');
        const receipt = await stageReleaseNotes({ version: o.stageVersion, from: o.from, to: o.to, out: o.out });
        const receiptPath = process.env.ELANOUS_RELEASE_STEP_RECEIPT;
        if (receiptPath) writeFileSync(receiptPath, JSON.stringify(receipt));
        console.log(JSON.stringify(receipt));
        return;
      }
      if (!o.from || o.out) throw new Error('release notes: --from is required for drafts');
      const to = o.to ?? 'HEAD';
      const { draftReleaseNotes, readLandedCommits, renderReleaseNotes } = await import('../../scripts/release-notes.js');
      console.log(renderReleaseNotes(draftReleaseNotes(readLandedCommits(o.from, to), o.from, to)));
    });
  release.command('cut-branch')
    .description('원래 컷에 main 의 수리 커밋만 얹은 release/<v> 가지를 만들고 push. --append --dry-run 은 충돌 import 정의 커밋을 의존 pick 으로 최대 2개 제안한다')
    .requiredOption('--version <v>', '릴리스 판(x.y.z)')
    .option('--base <sha>', '원래 컷 SHA(--append 에서 생략하면 런 원장 version-release 기록이나 release/<v> 끝의 첫 부모에서 스스로 찾는다)')
    .requiredOption('--pick <sha...>', '차례로 얹을 main 커밋 SHA')
    .option('--repo-root <path>', 'cut-branch 를 실행할 checkout (기본값: 현재 폴더)')
    .option('--append', '이미 있는 release/<v> 를 출발점으로 fast-forward push(강제 push 없음)')
    .option('--dry-run', 'push 없이 계획 출력; --append 는 임시 worktree 충돌과 의존 pick 후보도 확인')
    .option('--json', '결과 한 줄 JSON(stdout)')
    .action(async (o: { version: string; base?: string; pick: string[]; repoRoot?: string; append?: boolean; dryRun?: boolean; json?: boolean }) => {
      await jsonAction(o.json, async (log) => (resumeDeps.cutBranch ?? cutReleaseBranch)({ ...o, log }), () => true);
    });
  const runAction = async (o: { version: string; cutCommit?: string; mainCut?: boolean; prerelease?: string; dryRun?: boolean; ifReady?: boolean; readinessCountdown?: boolean; publishAt?: string; forceFreeze?: boolean; forceNew?: boolean; gateExecutor?: string; gateHost?: string; gatePodPool?: string; opApprovalMarker?: string; json?: boolean }, logRun = console.log): Promise<boolean | AutoStartDeferral | undefined> => {
      const launchRefusal = releaseRunLaunchRefusal({ sourcePath: fileURLToPath(import.meta.url) });
      if (launchRefusal) {
        debug.log('release.run', 'seat-launch-refused', { seat: process.env.ELANOUS_TRACK ?? null, cwd: process.cwd(), reason: launchRefusal });
        if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, reason: 'seat-launch-refused', error: launchRefusal })}\n`);
        else console.error(`⛔ ${launchRefusal}`);
        process.exitCode = 1;
        return false;
      }
      // Only the rc rehearsal channel is operated for now (alpha/beta stay valid version shapes, not run options).
      if (o.prerelease !== undefined && o.prerelease !== 'rc') {
        const message = `--prerelease supports rc only: ${o.prerelease}`;
        if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, error: message })}\n`);
        else console.error(`⛔ ${message}`);
        process.exitCode = 1;
        return false;
      }
      // A malformed --publish-at is refused before readiness, so --if-ready cannot defer it as a success.
      const publishAtInvalid = o.publishAt === undefined ? null : publishAtError(o.publishAt);
      if (publishAtInvalid) {
        if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, error: publishAtInvalid })}\n`);
        else console.error(`⛔ ${publishAtInvalid}`);
        process.exitCode = 1;
        return false;
      }
      let branchCutBaseCommit: string | undefined;
      if (!o.dryRun) {
        const cliCommit = codeRevision();
        const freshnessCut = releaseCliFreshnessCutRevision(o.cutCommit);
        try {
          const freshness = assertReleaseCliFresh(process.cwd(), cliCommit, freshnessCut);
          if (o.cutCommit === undefined && !o.mainCut) branchCutBaseCommit = freshness.cutCommit;
        }
        catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          debug.log('release.run', 'stale-cli-refused', { version: o.version, cliCommit: cliCommit ?? null, cutCommit: freshnessCut ?? 'origin/main', reason: message });
          if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, reason: 'stale-cli', error: message })}\n`);
          else console.error(`⛔ ${message}`);
          process.exitCode = 1;
          return false;
        }
      }
      const ledgerRoot = releaseRunDeps.ledgerRoot ?? releaseLedgerRoot();
      if (!o.dryRun) {
        const active = findActiveReleaseRun(o.version, ledgerRoot) ?? readActiveForceReleaseRun(o.version, ledgerRoot);
        if (active) {
          const error = `release run already running: ${o.version} runId=${active.runId} pid=${active.pid} startedAt=${active.startedAt}`;
          debug.log('release.run', 'already-running', { version: o.version, ...active });
          if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, reason: 'already-running', error, ...active })}\n`);
          else console.error(`⛔ ${error}`);
          process.exitCode = 1;
          return false;
        }
      }
      const prerelease = o.prerelease as PrereleaseKind | undefined;
      if (!o.dryRun) {
        try {
          const frozen = readLandingFreeze(releaseRunDeps.freezeRoot);
          if (frozen) {
            debug.log('release.run', o.forceFreeze ? 'freeze-forced' : 'frozen', { version: o.version, reason: frozen.reason, until: frozen.until });
            if (!o.forceFreeze) {
              // `--if-ready` (the scheduled path) defers quietly; a direct run fails — the release run is run again after `freeze off`.
              if (o.ifReady) {
                if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: true, skipped: true, reason: 'frozen', detail: landingFreezeMessage(frozen) })}\n`);
                else logRun(`· ${landingFreezeMessage(frozen)} · 릴리스 루프 연기`);
              } else {
                if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, reason: 'frozen', error: landingFreezeMessage(frozen) })}\n`);
                else console.error(`⛔ ${landingFreezeMessage(frozen)} · 릴리스 루프 거부(--force-freeze 로만 강행)`);
                process.exitCode = 1;
              }
              return o.ifReady ? { deferred: true, reason: 'frozen' } : false;
            }
          }
        } catch (e) {
          if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, error: (e as Error).message })}\n`);
          else console.error(`⛔ ${(e as Error).message}`);
          process.exitCode = 1;
          return false;
        }
      }
      // A prerelease rehearsal never reads the stable version's readiness (checklist cells): it runs directly.
      if (o.ifReady && !o.dryRun && !prerelease) {
        try {
          const outcome = await runReleaseIfReady(o.version, {
            ledgerRoot: releaseRunDeps.ledgerRoot,
            forceNew: o.forceNew,
            readiness: (version, options) => releaseReadiness(version, { ledgerRoot: releaseRunDeps.ledgerRoot, checklist: releaseRunDeps.checklist,
              allowBeforeCut: o.readinessCountdown, ...options }),
            run: () => runUnattendedRelease({ version: o.version, cutCommit: o.cutCommit, branchCutBaseCommit, mainCut: o.mainCut, prerelease, forceFreeze: o.forceFreeze, forceNew: o.forceNew, publishAt: o.publishAt, gateExecutor: o.gateExecutor, gateHost: o.gateHost, gatePodPool: o.gatePodPool, opApprovalMarker: o.opApprovalMarker }, releaseRunDeps),
          });
          if (outcome.skipped) {
            if (outcome.reason === 'already-running') {
              const active = findActiveReleaseRun(o.version, ledgerRoot) ?? readActiveForceReleaseRun(o.version, ledgerRoot);
              const lock = readReleaseRunLock(o.version, ledgerRoot);
              const error = `release run already running: ${o.version} runId=${active?.runId ?? 'pending'} pid=${active?.pid ?? lock?.pid ?? 'unknown'} startedAt=${active?.startedAt ?? lock?.startedAt ?? 'unknown'}`;
              if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, reason: 'already-running', error, ...(active ?? {}) })}\n`);
              else console.error(`⛔ ${error}`);
              process.exitCode = 1;
              return false;
            }
            if (o.json) await writeStdoutJson(`${JSON.stringify(outcome)}\n`);
            else logRun(`· 준비 안 됨 ${o.version} · ${outcome.reason} · ${outcome.detail}`);
            return { deferred: true, reason: outcome.reason };
          }
          const result = outcome.result;
          const ok = result.dryRun || result.state?.status === 'done' || result.state?.status === 'awaiting-approval';
          (o.json ? console.error : logRun)(`${result.dryRun ? '· 드라이런' : '▶ 릴리스 루프'} ${result.input.version} · 입력 ${JSON.stringify(result.input)}`);
          if (o.json) await writeStdoutJson(`${JSON.stringify({ ok, ...result })}\n`);
          if (!ok && !process.exitCode) process.exitCode = 1;
          return ok;
        } catch (e) {
          if (e instanceof LandingFrozenError) {
            // A freeze switched on after the entry check still defers the scheduled run rather than failing it.
            debug.log('release.run', 'frozen', { version: o.version, reason: e.freeze.reason, until: e.freeze.until, at: 'run-boundary' });
            if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: true, skipped: true, reason: 'frozen', detail: e.message })}\n`);
            else logRun(`· ${e.message} · 릴리스 루프 연기`);
            return { deferred: true, reason: 'frozen' };
          }
          if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, error: (e as Error).message })}\n`);
          else console.error(`⛔ ${(e as Error).message}`);
          process.exitCode = 1;
          return false;
        }
      }
      await jsonAction(o.json, async (log) => {
        const run = () => runUnattendedRelease({ version: o.version, dryRun: o.dryRun, cutCommit: o.cutCommit, branchCutBaseCommit, mainCut: o.mainCut, prerelease, forceFreeze: o.forceFreeze, forceNew: o.forceNew, publishAt: o.publishAt, gateExecutor: o.gateExecutor, gateHost: o.gateHost, gatePodPool: o.gatePodPool, opApprovalMarker: o.opApprovalMarker }, releaseRunDeps);
        const forceRun = () => {
          const atStart = releaseReadiness(o.version, { ledgerRoot, checklist: releaseRunDeps.checklist, isPidAlive: () => false });
          if (!atStart.ready) throw new Error(`release run --force-new not ready after claim: ${atStart.reason}`);
          return run();
        };
        let result: Awaited<ReturnType<typeof runUnattendedRelease>>;
        try { result = o.dryRun ? await run() : o.forceNew ? await withForceReleaseRunMarker(o.version, ledgerRoot, forceRun) : await withDirectReleaseRunLock(o.version, ledgerRoot, run); }
        catch (error) {
          if (!(error instanceof ReleaseRunClaimConflict)) throw error;
          const active = findActiveReleaseRun(o.version, ledgerRoot) ?? readActiveForceReleaseRun(o.version, ledgerRoot);
          const lock = readReleaseRunLock(o.version, ledgerRoot);
          throw new Error(`release run already running: ${o.version} runId=${active?.runId ?? 'pending'} pid=${active?.pid ?? lock?.pid ?? 'unknown'} startedAt=${active?.startedAt ?? lock?.startedAt ?? 'unknown'}`);
        }
        log(`${result.dryRun ? '· 드라이런' : '▶ 릴리스 루프'} ${result.input.version} · 입력 ${JSON.stringify(result.input)}`);
        return result;
      }, (r) => r.dryRun || r.state?.status === 'done' || r.state?.status === 'awaiting-approval');
  };
  release.command('run')
    .description('릴리스 루프 실행 — 원장 직전 판과 release.loop 설정으로 그래프 입력 구성 · --dry-run 은 입력만 출력')
    .requiredOption('--version <v>', '공개할 판(x.y.z)')
    .option('--cut-commit <sha>', 'origin/main HEAD 대신 컷으로 쓸 커밋(이미 자른 release/<v> 끝 — 옛 경로)')
    .option('--main-cut', '옛 경로: 판 올림을 main 에 착지(기본은 release/<v> 가지에만 올린다)')
    .option('--prerelease <kind>', '미리보기 판(rc) — <v>-rc.<다음 빈 번호> · npm next · GitHub pre-release · docs-land/ops-upgrade/dev-bump 건너뜀')
    .option('--dry-run', '체크리스트·그래프 실행 없이 전체 입력 보기')
    .option('--if-ready', '준비되지 않았으면 사유를 출력하고 성공으로 건너뛴다')
    .option('--publish-at <iso>', '승인·선행 노드 통과 뒤 지정 시각까지 발행 대기(오프셋 포함 ISO 시각)')
    .option('--force-freeze', '동결 중 게이트·발행 강행(관측 기록) — 가지 컷은 동결이 필요 없다 · 동결은 비상 스위치로 남는다')
    .option('--force-new', '같은 판의 살아 있는 릴리스 런을 확인한 뒤에도 새 런을 명시적으로 시작')
    .option('--gate-executor <pod|host>', 'gate 노드 실행기(기본 pod) — host 는 Pod 대신 SSH 호스트의 깨끗한 클론에서 같은 판정(면제 아님)')
    .option('--gate-host <ssh-host>', '--gate-executor host 의 SSH 호스트(기본 release.loop.gateRemote)')
    .option('--gate-pod-pool <spec>', 'gate Pod 풀 지정(기본 release.loop.gatePodPool · config 편집 없이 1회 지정)')
    .option('--op-approval-marker <text>', '발행 전 승인 마커 지정(기본 release.loop.opApprovalMarker 또는 기본 문구 · config 편집 없이 1회 지정)')
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { version: string; cutCommit?: string; mainCut?: boolean; prerelease?: string; dryRun?: boolean; ifReady?: boolean; publishAt?: string; forceFreeze?: boolean; forceNew?: boolean; gateExecutor?: string; gateHost?: string; gatePodPool?: string; opApprovalMarker?: string; json?: boolean }) => { await runAction(o); });
  // RELEASE-TRAFFIC-PREP-T1H — OP CEO #108102: 예행·발행 런 1시간 전 트래픽 컨트롤(영수증 = release/<v>/traffic-prep.json).
  release.command('traffic-prep')
    .description('런 1시간 전 트래픽 컨트롤 — cutAt−1h ~ cutAt 창 안에서만 traffic.json 을 gate 로 전환하고 영수증 기록 · rc 예행도 같은 단계 · --restore 는 런을 접을 때 원복')
    .requiredOption('--version <v>', '판(x.y.z)')
    .option('--prerelease <kind>', 'rc 예행 — release run --prerelease rc 와 같은 <v>-rc.<다음 빈 번호>')
    .option('--cut-at <iso>', '런 시작 시각(rc 예행 필수 · 정식은 일정 cutAt 과 같아야)')
    .option('--restore', '이 판의 traffic-prep 을 원복하고 영수증을 무효로 표시')
    .option('--json', '결과 한 줄 JSON(stdout)')
    .action(async (o: { version: string; prerelease?: string; cutAt?: string; restore?: boolean; json?: boolean }) => {
      await jsonAction(o.json, async (log) => {
        const { runTrafficPrepCommand } = await import('../../scripts/release-loop/traffic-node.js');
        const result = await runTrafficPrepCommand({ version: o.version, ...(o.prerelease !== undefined ? { prerelease: o.prerelease } : {}),
          ...(o.cutAt !== undefined ? { cutAt: o.cutAt } : {}), ...(o.restore ? { restore: true } : {}) });
        log(result.ok ? ('detail' in result ? result.detail : `✅ traffic-prep ${result.version}${o.restore ? ' 원복' : ''} · ${result.receiptPath}`)
          : `⛔ traffic-prep ${result.version} ${result.reason}: ${result.detail}`);
        return result;
      }, (result) => result.ok);
    });
  release.command('preflight')
    .description('컷 전 사전 점검(기본 읽기 전용) — --countdown 은 단계 판정 모델만 표시하고 컷을 실행하지 않는다. --allow-side-effects 를 명시해야 실패 우편·원장을 기록한다.')
    .requiredOption('--version <v>', '점검할 판(x.y.z)')
    .option('--publish-at <iso>', '계획 발행 시각(기본: 컷 뒤 첫 07·18시 KST)')
    .option('--countdown', '발사 카운트다운 — T−120 노트·export·게이트 모의 → T−60 컷 트리 고정⊕msb1 자리 → T−30 gate 모드 → T0 컷 · 기본 dry-run')
    .option('--allow-side-effects', '카운트다운 실패 때 담당 자리 우편·부적합 보고 원장 기록 허용(명시적 opt-in)')
    .option('--json', '결과 한 줄 JSON(stdout)')
    .action(async (o: { version: string; publishAt?: string; countdown?: boolean; allowSideEffects?: boolean; json?: boolean }) => {
      try {
        if (o.countdown) {
          const countdown = await runReleaseCountdown(o.version, { publishAt: o.publishAt, releaseRunDeps, allowSideEffects: o.allowSideEffects,
            sourcePath: fileURLToPath(import.meta.url) });
          if (o.json) await writeStdoutJson(`${JSON.stringify(countdown)}\n`);
          else for (const line of formatCountdown(countdown)) console.log(line);
          if (countdown.verdict === 'block') process.exitCode = 1;
          return;
        }
        const result = await releasePreflight(o.version, { publishAt: o.publishAt, releaseRunDeps, sourcePath: fileURLToPath(import.meta.url) });
        if (o.json) await writeStdoutJson(`${JSON.stringify(result)}\n`);
        else for (const line of formatPreflight(result)) console.log(line);
        if (result.blockers > 0) process.exitCode = 1;
      } catch (e) {
        if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, error: (e as Error).message })}\n`);
        else console.error(`⛔ ${(e as Error).message}`);
        process.exitCode = 1;
      }
    });
  // LIGHT-RC (0.2.19) — read-only for the ledger · never touches the landing freeze or launches Pods.
  release.command('light-rc')
    .description('가벼운 RC 점검 — 직전 판 컷(또는 --base) 이후 변경 범위 self gate ⊕ 상시 목록(release/light-rc-always.txt)을 원격 게이트 호스트에서 · 새 회귀(introduced>0)면 exit 1')
    .requiredOption('--version <v>', '점검할 판(x.y.z)')
    .option('--base <ref>', '비교 기준(기본: git merge-base origin/main origin/release/<원장 직전 판>)')
    .option('--head <ref>', '잴 커밋(기본: git fetch origin main 뒤 origin/main — 작업 트리 HEAD 가 아니다 · 다르면 분리 체크아웃에서 잰다)')
    .option('--remote <host>', '게이트 호스트(기본 config gateRemote.host)')
    .option('--local', '원격 대신 이 기계에서 돌린다(원격 자식이 이것으로 다시 불린다)')
    .option('--shards <n>', '시험 분할 수', '4')
    .option('--shard-concurrency <n>', '동시에 실행할 조각 묶음 수 (1–4, 기본 3)')
    .option('--fixed-shard-distribution', 'self gate 에 그대로 전달 — RSS 사전 측정 없이 --shards N 조각에 정렬 라운드로빈 고정 배정(opt-in · 원격 자식 전달)')
    .option('--rehearsal-tui', '리허설 전용 TUI 화면 점검(원격 자식 전달)')
    .addOption(new Option('--legacy-self-gate').hideHelp())
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { version: string; base?: string; head?: string; remote?: string; local?: boolean; shards: string; shardConcurrency?: string; fixedShardDistribution?: boolean; rehearsalTui?: boolean; legacySelfGate?: boolean; json?: boolean }) => {
      // The root strips `--local` from argv (remote-bookmark attach) before Commander sees it — same read as `self gate`.
      const local = !!o.local || process.argv.slice(2).includes('--local');
      await jsonAction(o.json, async (log) => {
        if (o.remote !== undefined && local) throw new Error('release light-rc: --remote and --local cannot be combined');
        const shards = Number(o.shards);
        const result = await runLightRc(o.version, { base: o.base, head: o.head, remote: o.remote, local, shards, ...(o.shardConcurrency !== undefined ? { shardConcurrency: Number(o.shardConcurrency) } : {}), ...(o.fixedShardDistribution ? { fixedShardDistribution: true } : {}), rehearsalTui: o.rehearsalTui, legacySelfGate: o.legacySelfGate, ledgerRoot: releaseRunDeps.ledgerRoot, log: (l) => console.error(l) }, lightRcDeps);
        for (const line of formatLightRc(result)) log(line);
        return result;
      }, (r) => r.ok);
    });
  release.command('resume')
    .description('실패한 릴리스 런을 이어 달린다 — cut-branch --append 로 고친 release/<v> 새 끝을 version-release 기록에 반영(빨리감기만·상태 백업) 뒤 --from 노드부터')
    .requiredOption('--run <runId>', '실패한 release-loop 런 ID')
    .option('--from <node>', '다시 시작할 노드(게이트 면제 시 --waive gate면 생략 가능)')
    .option('--partial', 'GATE-PARTIAL — --from gate 에서 바뀐 시험 ⊕ 앞 실패 ⊕ 바뀐 코드에 import 로 닿는 시험만 다시 돈다(끝이 움직인 --from gate 는 기본 · 의심이면 전체 게이트)')
    .option('--no-partial', 'GATE-REUSE-BY-DIFF 기본 부분 재검을 끄고 전체 게이트')
    .option('--waive <node>', '저장된 실패 노드 한 개를 면제(--from 은 그 노드 그대로)')
    .option('--owner-waive <node>', '소유자 직권으로 실패 gate를 통과하고 known issue로 기록')
    .option('--reason <text>', '면제 또는 budget-exceeded 재개 사유')
    .option('--resume-budget-exceeded', 'budget-exceeded 런을 --reason 사유와 함께 재개하고 실행 카운터를 재설정해 기록')
    .option('--approved-by <identity>', '게이트 면제 승인자 — 기본 ELANOUS_SEAT')
    .option('--waive-evidence-run <runId>', '--waive gate 가 승계할 같은 판의 앞 런(또는 append 전 이 런) — 그 gate 가 면제 기록으로 통과했고 지금 컷이 그 컷의 자손일 때만 · 추가 커밋을 면제 원장에 기록')
    .option('--accepted-regressions <json>', '알려진 문제 추가 입력 JSON 배열 [{"id":"…","note":"…"}]')
    .option('--gate-executor <pod|host>', '다시 도는 gate 의 실행기 전환(--from gate 이전만) — 런 입력에 기록 · 면제 아님')
    .option('--gate-host <ssh-host>', '--gate-executor host 의 SSH 호스트(기본 저장된 런 입력 gateRemote)')
    .option('--gate-pod-pool <pool>', '다시 도는 gate 의 Pod 풀을 전환(--from gate 이전만) — 런 입력에 기록')
    .option('--reroute-shard <pod-N|auto>', '같은 컷의 조각 한 개를 새로 측정하고 나머지 완전 영수증은 승계(--from gate)')
    .option('--shard-host <pool-context>', '재지정 조각의 호스트 수동 지정(생략 시 가용 능력 기반 배치)')
    .option('--shard-os <darwin|linux>', '재지정 pod-N 조각에 필요한 OS 능력')
    .option('--repin-cut-commit <sha>', '--cut-commit 로 고정된 런을 수리 커밋을 얹은 새 컷(40자 · 기록된 컷의 자손)으로 «같은 runId» 에서 재개 — 컷을 쓴 노드부터 다시, 바뀐 컷은 런 입력에 기록')
    .option('--command-root <path>', '노드 명령을 실행할 컷 tip checkout(생략 시 현재 폴더)')
    .option('--dry-run', '재개 preflight만 수행하고 런·상태 원장·시도 횟수는 변경하지 않는다')
    .option('--json', '결과 한 줄 JSON(stdout)')
    .action(async (o: { run: string; repinCutCommit?: string; from?: string; partial?: boolean; waive?: string; ownerWaive?: string; reason?: string; resumeBudgetExceeded?: boolean; approvedBy?: string; waiveEvidenceRun?: string; acceptedRegressions?: string; gateExecutor?: string; gateHost?: string; gatePodPool?: string; rerouteShard?: string; shardHost?: string; shardOs?: string; commandRoot?: string; dryRun?: boolean; json?: boolean }) => {
      await jsonAction(o.json, async (log) => {
        let acceptedRegressions: AcceptedRegression[] | undefined;
        if (o.acceptedRegressions !== undefined) {
          try { acceptedRegressions = JSON.parse(o.acceptedRegressions) as AcceptedRegression[]; }
          catch { throw new Error('--accepted-regressions must be a JSON array of {id, note}'); }
          if (!Array.isArray(acceptedRegressions) || acceptedRegressions.some((issue) => !issue ||
            typeof issue.id !== 'string' || !issue.id.trim() || typeof issue.note !== 'string' || !issue.note.trim())) {
            throw new Error('acceptedRegressions must be an array of {id, note}');
          }
        }
        if (o.waive !== undefined && !o.waive.trim()) throw new Error('--waive must not be empty');
        if (o.resumeBudgetExceeded && (!o.reason?.trim() || o.waive !== undefined || o.ownerWaive !== undefined || o.acceptedRegressions !== undefined))
          throw new Error('--resume-budget-exceeded requires --reason and cannot be combined with a waiver');
        if (!o.resumeBudgetExceeded && o.reason !== undefined && o.waive === undefined && o.ownerWaive === undefined)
          throw new Error('--reason requires --waive/--owner-waive or --resume-budget-exceeded');
        if (!o.resumeBudgetExceeded && o.ownerWaive === undefined && (o.waive === undefined) !== (o.reason === undefined)) throw new Error('--waive <node> and --reason <text> must be supplied together');
        if (o.shardOs !== undefined && o.shardOs !== 'darwin' && o.shardOs !== 'linux') throw new Error('--shard-os must be darwin or linux');
        const shardOs = o.shardOs as 'darwin' | 'linux' | undefined;
        const from = o.from ?? (o.waive === 'gate' || o.ownerWaive === 'gate' ? 'gate' : undefined);
        if (!from) throw new Error('--from is required unless --waive gate is used');
        const approvedBy = o.approvedBy ?? (o.waive === 'gate' ? process.env.ELANOUS_SEAT : undefined);
        if (o.ownerWaive !== undefined && !o.reason?.trim()) throw new Error('--owner-waive requires --reason');
        if (o.ownerWaive !== undefined && !o.approvedBy?.trim()) throw new Error('--owner-waive requires --approved-by');
        if (o.ownerWaive !== undefined && o.waive !== undefined) throw new Error('--owner-waive and --waive are mutually exclusive');
        if (o.waiveEvidenceRun !== undefined && o.waive !== 'gate' && o.ownerWaive !== 'gate') throw new Error('--waive-evidence-run requires --waive gate (or --owner-waive gate)');
        const resumeOptions = { runId: o.run, from, partial: o.partial, commandRoot: o.commandRoot,
          ...(o.resumeBudgetExceeded ? { resumeBudgetExceeded: true } : {}),
          ...(o.waive === undefined ? {} : { waive: o.waive }),
          ...(o.ownerWaive === undefined ? {} : { ownerWaive: o.ownerWaive }),
          ...(o.reason === undefined ? {} : { reason: o.reason }),
          ...(approvedBy === undefined ? {} : { approvedBy }),
          ...(o.waiveEvidenceRun === undefined ? {} : { waiveEvidenceRun: o.waiveEvidenceRun }),
          ...(o.repinCutCommit === undefined ? {} : { repinCutCommit: o.repinCutCommit }),
          ...(o.acceptedRegressions === undefined ? {} : { acceptedRegressions }),
          ...(o.gateExecutor === undefined ? {} : { gateExecutor: o.gateExecutor }),
          ...(o.gateHost === undefined ? {} : { gateHost: o.gateHost }),
          ...(o.gatePodPool === undefined ? {} : { gatePodPool: o.gatePodPool }),
          ...(o.rerouteShard === undefined ? {} : { rerouteShard: o.rerouteShard }),
          ...(o.shardHost === undefined ? {} : { shardHost: o.shardHost }),
          ...(shardOs === undefined ? {} : { shardOs }) };
        if (o.dryRun) {
          const plan = await planResumeReleaseRun(resumeOptions, { ...resumeDeps, onSource: log });
          const gate = formatResumeGatePlan(plan.gatePlan.mode, plan.gatePlan.reason, plan.partial);
          log(`· 재개 preflight 통과 · ${plan.version} · ${plan.fromNode}부터 · tip ${plan.tip.to.slice(0, 12)}${plan.tip.changed ? ` (기록 tip ${plan.tip.from.slice(0, 12)}에서 이동)` : ''} · ${gate} · ${plan.priorCountKnown ? `시도 ${plan.nextAttempt}` : `새 원장 기록 ${plan.nextAttempt} (이전 횟수 미측정)`} · 실행·원장 변경 없음`);
          return plan;
        }
        const result = await resumeReleaseRun(resumeOptions, { ...resumeDeps, onSource: log });
        const executorOverride = [...(result.state.inputOverrides ?? [])].reverse().find((item) => item.kind === 'gate-executor');
        const poolOverride = [...(result.state.inputOverrides ?? [])].reverse().find((item) => item.kind === 'gate-pod-pool');
        if (o.gateExecutor !== undefined && executorOverride?.kind === 'gate-executor') log(`⇄ gate 실행기 ${executorOverride.set.gateExecutor}${executorOverride.set.gateRemote ? ` @ ${executorOverride.set.gateRemote}` : ''} (런 입력에 기록 · 면제 아님)`);
        if (o.gatePodPool !== undefined && poolOverride?.kind === 'gate-pod-pool') log(`⇄ gate Pod 풀 ${poolOverride.set.gatePodPool} (런 입력에 기록)`);
        if (result.partial.requested) log(result.partial.applied
          ? `◐ 부분 재검${result.partial.auto ? '(기본)' : ''}: ${result.partial.files}파일${result.partial.invalidatedShardIds?.length ? ` · 손상 receipt 재측 ${result.partial.invalidatedShardIds.join(',')}` : ''}${result.partial.closure ? ` (코드 닿음 ${result.partial.closure.reached} · 닫힘 불투명 ${result.partial.closure.opaque})` : ''} · 나머지는 앞 게이트(${result.partial.priorCommit.slice(0, 12)}) 결과를 잇는다`
          : `● 전체 게이트로: ${result.partial.reason}`);
        log(`${result.tip.changed ? `↻ ${result.tip.branch} ${result.tip.from.slice(0, 12)} → ${result.tip.to.slice(0, 12)} (백업 ${result.tip.backup})` : `· ${result.tip.branch} 끝 그대로 ${result.tip.to.slice(0, 12)}`} · ${from} 부터 → ${result.state.status}`);
        return { tip: result.tip, partial: result.partial, status: result.state.status, runId: result.state.runId,
          ...(o.gateExecutor !== undefined && executorOverride?.kind === 'gate-executor' ? { gateExecutor: executorOverride } : {}),
          ...(o.gatePodPool !== undefined && poolOverride?.kind === 'gate-pod-pool' ? { gatePodPool: poolOverride } : {}) };
      }, (r) => 'preflight' in r || r.status === 'done' || r.status === 'awaiting-approval');
    });
  // RELEASE-RECOVER-ONE-CMD (0.2.36): the three repair steps RUNBOOK-release-recover chained by hand, in one command.
  release.command('recover')
    .description('발행 실패 복구를 한 명령으로 — release/<v> 에 수리 커밋을 fast-forward 로 얹는 append dry-run → append → resume --from export-check. resume이 거부할 런(상태 · --from 배치 · 컷 정체 · 시도 원장)은 append 전에 읽기 전용으로 먼저 가려 가지를 먼저 움직이지 않는다 · 원장의 append-ok가 가지 끝에 살아 있으면 append 없이 resume부터 재진입한다 · 한 단계라도 실패하면 그 자리에서 멈추고 다음 단계는 실행하지 않는다(사람 판단) · 단계 결과는 resume-attempts 원장에 남는다')
    .requiredOption('--run <runId>', '실패한 release-loop 런 ID')
    .requiredOption('--pick <sha...>', 'release/<v> 에 fast-forward 로 얹을 main 수리 커밋 SHA')
    .option('--from <node>', '재개 시작 노드 — 기본 export-check(컷을 쓰는 첫 노드)')
    .option('--command-root <path>', '노드 명령을 실행할 컷 tip checkout — 생략 시 recover가 append tip 의 임시 checkout 을 직접 마련한다(운영자 checkout 은 그대로) · 직접 지정하면 사람 판단 경계다: 계획 단계에서 tip 과 대조해 다르면 멈춘다')
    .option('--repo-root <path>', 'append(cut-branch)를 실행할 checkout — git remote origin 이 있는 곳(생략 시 현재 폴더)')
    .option('--no-partial', 'GATE-REUSE-BY-DIFF 기본 부분 재검을 끄고 전체 게이트')
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { run: string; pick: string[]; from?: string; commandRoot?: string; repoRoot?: string; partial?: boolean; json?: boolean }) => {
      await jsonAction(o.json, async (log) => {
        try {
          return await recoverReleaseRun({ runId: o.run, pick: o.pick,
            ...(o.from === undefined ? {} : { from: o.from }),
            ...(o.commandRoot === undefined ? {} : { commandRoot: o.commandRoot }),
            ...(o.repoRoot === undefined ? {} : { repoRoot: o.repoRoot }),
            ...(o.partial === undefined ? {} : { partial: o.partial }) },
          { ...resumeDeps, onSource: log });
        } catch (caught) {
          if (!(caught instanceof ReleaseRecoverStopped)) throw caught;
          return { ok: false as const, error: caught.message, stages: [...caught.stages], notRun: [...caught.notRun] };
        }
      }, (r) => r.stages.every((stage) => stage.outcome === 'ok'));
    });
  release.command('recover-landing')
    .description('착지 알림 수동 재생 입구 — merge SHA로 중복을 억제하고 append → tip 고정 → export-check 재개를 수행한다. release-loop event hook 착지 전에는 사람이 직접 호출한다')
    .requiredOption('--run <runId>', '실패한 release-loop 런 ID')
    .requiredOption('--merge <sha>', 'main에 착지한 수리 커밋의 전체 40자리 SHA')
    .option('--from <node>', '재개 시작 노드 — 기본 export-check')
    .option('--command-root <path>', '재개 명령을 실행할 checkout — 생략 시 append tip 임시 checkout')
    .option('--repo-root <path>', 'append를 실행할 checkout — origin remote 필요')
    .option('--no-partial', 'Pod image digest 등이 맞지 않으면 전체 gate를 실행하며 부분 재검을 사용하지 않음')
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { run: string; merge: string; from?: string; commandRoot?: string; repoRoot?: string; partial?: boolean; json?: boolean }) => {
      await jsonAction(o.json, async (log) => {
        try {
          const partial = recoverLandingPartialOption(o.partial);
          return await recoverReleaseRunFromLanding({ runId: o.run, mergeSha: o.merge,
            ...(o.from === undefined ? {} : { from: o.from }),
            ...(o.commandRoot === undefined ? {} : { commandRoot: o.commandRoot }),
            ...(o.repoRoot === undefined ? {} : { repoRoot: o.repoRoot }),
            ...(partial === undefined ? {} : { partial }) },
          { ...resumeDeps, onSource: log });
        } catch (caught) {
          if (!(caught instanceof ReleaseRecoverStopped)) throw caught;
          return { ok: false as const, error: caught.message, stages: [...caught.stages], notRun: [...caught.notRun], duplicate: false };
        }
      }, (r) => r.duplicate || r.stages.every((stage) => stage.outcome === 'ok'));
    });
  release.command('gate-history')
    .description('GATE-FAIL-HISTORY (0.2.29) — 판을 넘는 게이트 실패 표 — 모든 release-loop·light-rc 런 원장 ⊕ gate-verdict 에서 시험 파일별 introduced·preexisting·env·flaky 횟수 · 마지막 실패 판 · 원인 PR(수리 PR 본문 «원인 #N»)')
    .option('--since <판|일>', '이 판(x.y.z)부터 · 또는 그 날(YYYY-MM-DD) 이후 시작된 런부터')
    .option('--top <n>', '가장 자주 깨지는 순 상위 n 줄', '20')
    .option('--apply-watchlist', '감시 목록(최근 3판 중 2판 이상 새 실패·흔들림)을 release/light-rc-always.txt 에 자동 추가(없는 줄만)')
    .option('--json', '결과 한 줄 JSON(stdout) · 사람 줄은 stderr')
    .action(async (o: { since?: string; top: string; applyWatchlist?: boolean; json?: boolean }) => {
      const log = o.json ? console.error : console.log;
      try {
        const top = Number(o.top);
        if (!/^\d+$/.test(o.top) || !Number.isSafeInteger(top)) throw new CliUserError(`--top 은 0 이상의 정수다: ${o.top}`);
        const instanceRoots = [effectiveInstanceRoot()];
        const ledgerRoots = getElanousConfigDirOverride() ? [effectiveInstanceRoot()] : [releaseRunDeps.ledgerRoot ?? releaseLedgerRoot()];
        const report = gateHistory({ instanceRoots, ledgerRoots, since: o.since }, { mergedPrs: ghMergedPrs });
        let applied = { added: [] as string[], file: 'release/light-rc-always.txt' };
        if (o.applyWatchlist && report.watchList.length) {
          const file = applied.file;
          const text = existsSync(file) ? readFileSync(file, 'utf8') : '# LIGHT-RC (0.2.19) — tests `release light-rc` always runs, whatever changed since the previous cut.\n# One repository-relative path per line · `#` starts a comment.\n';
          const next = applyWatchList(text, report.watchList);
          if (next.added.length) {
            writeFileSync(file, next.text, { mode: 0o644 });
            debug.log('release.gate-history', 'watchlist-applied', { added: next.added, file });
          }
          applied = { added: next.added, file };
        }
        if (o.json) await writeStdoutJson(`${JSON.stringify({ ...report, rows: report.rows.slice(0, top), top, ...(o.applyWatchlist ? { applied } : {}) })}\n`);
        else {
          for (const line of formatGateHistory(report, top)) log(line);
          if (o.applyWatchlist) {
            if (!report.watchList.length) log('감시 목록에 추가할 파일이 없다');
            else if (!applied.added.length) log(`감시 목록은 이미 있다: ${report.watchList.join(' · ')}`);
            else log(`✅ 감시 목록 ${applied.added.length}줄 추가: ${applied.added.join(' · ')} → ${applied.file}`);
          }
        }
      } catch (e) {
        if (o.json) await writeStdoutJson(`${JSON.stringify({ ok: false, error: (e as Error).message })}\n`);
        else console.error(`⛔ ${(e as Error).message}`);
        process.exitCode = 1;
      }
    });
  release.command('rehearsal').description('판 일정에서 컷 전 가벼운 RC 두 단계').command('tick')
    .description('15분 틱: 다음 판 컷 −7h · −150m RC 계획(기본 보기만)')
    .option('--apply', '도장 선점 후 해당 단계 실행')
    .option('--checkout <dir>', 'Use a clean checkout for rehearsal (defaults to a dedicated checkout)')
    .option('--shards <n>', '시험 분할 수')
    .option('--remote <host>', '게이트 호스트')
    .option('--pod-pool <spec>', 'aws1 예행 전용 단일 Pod 멤버(기본 release.loop.gatePodPool)')
    .option('--recovery-run <id>', '기존 실패 release-loop 런을 gate에서 명시적으로 재개(기본 예약 틱과 분리)')
    .option('--json', '결과 한 줄 JSON(stdout)')
    .action(async (o: { apply?: boolean; checkout?: string; shards?: string; remote?: string; podPool?: string; recoveryRun?: string; json?: boolean }) => {
      await jsonAction(o.json, async (log) => {
        const ledgerRoot = scheduleLedgerRoot();
        if (o.recoveryRun !== undefined) {
          if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(o.recoveryRun)) throw new Error('release rehearsal recovery: invalid run id');
          if (o.shards !== undefined || o.remote !== undefined || o.podPool !== undefined) throw new Error('release rehearsal recovery: --shards, --remote, and --pod-pool are unsupported; use the saved gate settings');
          const resumeOptions = { runId: o.recoveryRun, from: 'gate', commandRoot: o.checkout ?? process.cwd() };
          if (!o.apply) {
            const plan = await planResumeReleaseRun(resumeOptions, resumeDeps);
            log(`· 리허설 복구 사전점검 ${plan.preflight} · run ${plan.runId} · ${plan.version} · from ${plan.fromNode} · gate ${plan.gatePlan.mode}`);
            return { recovery: 'planned', ...plan };
          }
          if (!mayWriteLedger('release rehearsal recovery', false, ledgerRoot)) throw new Error('release rehearsal recovery: ledger write denied');
          const schedules = listSchedules(ledgerRoot);
          if (schedules.length === 0) {
            const resumed = await resumeReleaseRun(resumeOptions, resumeDeps);
            log(`· 리허설 복구 완료 · run ${o.recoveryRun} · ${resumed.state.status} · gate에서 재개`);
            return { recovery: 'resumed', runId: o.recoveryRun, status: resumed.state.status, ...resumed };
          }
        }
        if (o.apply && !mayWriteLedger('release rehearsal tick', false, ledgerRoot)) throw new Error('release rehearsal tick: ledger write denied');
        const result = await runRehearsalTick({ apply: o.apply, checkout: o.checkout, shards: o.shards === undefined ? undefined : Number(o.shards), remote: o.remote, podPool: o.podPool, recoveryRun: o.recoveryRun, ledgerRoot }, {
          ...rehearsalDeps,
          resumeGate: rehearsalDeps.resumeGate ?? (async (runId, checkout) => {
            const resumed = await resumeReleaseRun({ runId, from: 'gate', commandRoot: checkout }, resumeDeps);
            const gate = resumed.state.nodes.find((node) => node.nodeId === 'gate');
            if (typeof gate?.output !== 'string') throw new Error('release resume --from gate produced no gate output');
            const outputLine = gate.output.split(/\r?\n/).filter((line) => line.trim().startsWith('{')).at(-1);
            if (!outputLine) throw new Error('release resume --from gate produced no JSON output');
            let parsed: Record<string, unknown>;
            try { parsed = JSON.parse(outputLine) as Record<string, unknown>; }
            catch { throw new Error('release resume --from gate produced invalid gate JSON'); }
            const startedAt = Date.parse(gate?.startedAt ?? '');
            const endedAt = Date.parse(gate?.endedAt ?? '');
            const summary = parsed.partialSummary as { files?: unknown } | undefined;
            if (!Number.isSafeInteger(summary?.files) || Number(summary!.files) < 0) throw new Error('release resume --from gate omitted measured partialSummary.files');
            if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt) || endedAt < startedAt) throw new Error('release resume --from gate omitted valid gate timestamps');
            return { files: Number(summary!.files),
              durationMs: endedAt - startedAt,
              poolOverwriteApplied: (resumed.state.inputOverrides ?? []).some((item) => item.kind === 'gate-pod-pool'),
              ok: resumed.state.status === 'done' && parsed.outcome === 'ok' };
          }),
        });
        log(`· 리허설 ${result.status}${'version' in result ? ` ${result.version}` : ''}${result.status === 'due' ? ` · 실행 ${result.run ?? '-'} · 건너뜀 ${result.supersede.join(', ') || '-'}` : ''}`);
        for (const stamp of result.stamps ?? []) {
          if (stamp.outcome === 'unmeasured' && !stamp.result && stamp.shardPlan && (stamp.shardPlan.testFiles === 0 || stamp.shardPlan.gatePlanShards === null))
            log(`· 리허설 ${stamp.version} ${stamp.step} · ${stamp.summary} · stage claim 해제 · 다음 tick 재시도`);
        }
        return result;
      // Recovery results carry no tick fields; the widened view keeps the same runtime verdict (main's tsc touch-clean).
      }, (raw) => {
        const result = raw as { status?: string; notificationFailures?: number; stamps?: readonly { outcome: string }[] };
        return result.status !== 'failed' && !result.notificationFailures && !result.stamps?.some((stamp) => !['ok', 'superseded'].includes(stamp.outcome));
      });
    });
  release.command('auto-start')
    .description('컷 전 준비태세를 미리 점검하고 GO 때 릴리스 시작 · --apply 로 release run --if-ready 실행')
    .option('--window-minutes <n>', '컷 전 준비태세 점검 창(분)', '15')
    .option('--apply', '선택한 판을 release run --if-ready 로 시작')
    .option('--json', '결과 한 줄 JSON(stdout)')
    .action(async (o: { windowMinutes: string; apply?: boolean; json?: boolean }) => {
      await jsonAction(o.json, async (log) => {
        // Same authority as `release run`'s refusal: graph-run ledger, then a live force marker, then a run.lock whose
        // pid is alive — the same liveness releaseReadiness refuses on, so the reason line can name the lock's startedAt.
        const activeRun = (version: string, ledgerRoot: string) => {
          const live = findActiveReleaseRun(version, ledgerRoot) ?? readActiveForceReleaseRun(version, ledgerRoot);
          if (live) return live;
          const lock = readReleaseRunLock(version, ledgerRoot);
          return lock?.pid !== undefined && Number.isSafeInteger(lock.pid) && lock.pid > 0 && isPidAlive(lock.pid)
            ? { runId: 'pending', pid: lock.pid, startedAt: lock.startedAt ?? 'unknown' } : undefined;
        };
        const result = await autoStartScheduledRelease({
          windowMinutes: Number(o.windowMinutes), apply: o.apply, ledgerRoot: scheduleLedgerRoot(), activeRun,
          readiness: (version, ledgerRoot, now) => releaseReadiness(version, { ledgerRoot, now: () => now, checklist: releaseRunDeps.checklist, allowBeforeCut: true }),
          launch: async (version, launchOptions) => {
            const ran = await runAction({ version, ifReady: true, readinessCountdown: true, publishAt: launchOptions?.publishAt, json: false }, log);
            if (ran && typeof ran === 'object' && ran.deferred) return ran;
            // A run that appeared between readiness and launch is the same refusal, with its identity.
            if (ran === false && activeRun(version, scheduleLedgerRoot())) return { deferred: true, reason: 'already-running' };
            if (ran !== true) throw new Error(`release run 미시작 또는 실패: ${version}`);
          },
        });
        if (result.status === 'planned') log(`· 미리 보기 ${result.version} · 컷 ${result.cutAt} · 실행하려면 --apply`);
        else if (result.status === 'started') log(`▶ 릴리스 시작 ${result.version} · 컷 ${result.cutAt}${result.publishAt ? ` · 발행 ${result.publishAt}` : ''}`);
        else if (result.status === 'skipped') log(`· 릴리스 연기 ${result.version} · ${result.reason}`);
        else if (result.status === 'already-running') console.error(`⛔ 릴리스 이미 실행 중 ${result.version} · runId=${result.runId} pid=${result.pid} startedAt=${result.startedAt} · auto-start 거부`);
        else log('· 선택할 컷 없음');
        return result;
      }, (result) => result.status !== 'already-running');
    });
}

/** GOAL-CONTRACT-AT-REGISTRATION: a security4 declaration (the goal-contract@1 enum · never inferred). */
function security4Opt(value: string): 'none' | 'secret' | 'authz' | 'exec-approval' | 'data-loss' | 'unknown' {
  const v = value.trim();
  if (v === 'none' || v === 'secret' || v === 'authz' || v === 'exec-approval' || v === 'data-loss' || v === 'unknown') return v;
  throw new CliUserError(`잘못된 security4: ${value}`, 'none|secret|authz|exec-approval|data-loss|unknown');
}
