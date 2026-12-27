// GOAL-CHECK-SAYS-HOW-MUCH-IT-MEASURED-PROOF — proof scene for CHECK-SAYS-HOW-MUCH-IT-MEASURED (#53425)
// Exercises the shipped `runSelfGateCli`, `decidePrGateCache`, and `decideTrainVerdict` entries against a
// synthetic git repository in `ctx.universeRoot`, with only the test runner / baseline runner / git repo synthetic.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decidePrGateCache } from '../../../../scripts/release-loop/gate-pr-cache.js';
import { decideTrainVerdict } from '../../../../scripts/release-loop/train-verdict.js';
import { runSelfGateCli, type SelfGateCliDeps } from '../../../self-implement/gate-cli.js';
import type { BaselineProcessResult } from '../../../self-implement/gate-baseline.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TOTAL_RELATED_TESTS = 218;
const SHORT_CAP = 30;
const OUTSIDE_FAIL_INDEX = 180;
const MAIN_SHA = '1'.repeat(40);
const HEAD_SHA = '2'.repeat(40);
const DIFF_OUTPUT = 'src/core/target.ts\0';

function sha256Hex(value: string): string {
  return new Bun.CryptoHasher('sha256').update(value).digest('hex');
}

function initSyntheticRepo(root: string): { repoDir: string; testPaths: string[] } {
  const repoDir = join(root, 'repo');
  mkdirSync(join(repoDir, 'src/core'), { recursive: true });
  mkdirSync(join(repoDir, 'scripts'), { recursive: true });
  mkdirSync(join(repoDir, 'test'), { recursive: true });

  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: repoDir, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    return (r.stdout ?? '').trim();
  };

  git('init', '-q', '-b', 'main');
  writeFileSync(join(repoDir, 'src/core/target.ts'), 'export const target = 1;\n');

  const testPaths: string[] = [];
  for (let i = 0; i < TOTAL_RELATED_TESTS; i++) {
    const rel = `test/caller-${String(i).padStart(3, '0')}.test.ts`;
    testPaths.push(rel);
    writeFileSync(
      join(repoDir, rel),
      `import { target } from '../src/core/target.js';\nvoid target;\n`,
    );
  }

  git('add', '.');
  git('-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '-m', 'main base');

  git('checkout', '-q', '-b', 'feature');
  writeFileSync(join(repoDir, 'src/core/target.ts'), 'export const target = 2;\n');
  git('add', 'src/core/target.ts');
  git('-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '-m', 'change target');

  return { repoDir, testPaths };
}

function baseNoopPolicyDeps(): Partial<SelfGateCliDeps> {
  return {
    runAndroidGate: () => 0,
    runIosGate: () => 0,
    runPwaGate: () => 0,
    runIsolationGate: () => 0,
    runMockModuleRestoreGate: () => 0,
    runModelHardcodeGate: () => 0,
    runDaemonPortGate: () => 0,
    runHostPathLiteralGate: () => 0,
    runPolicyConstantsGate: () => 0,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CHECK-SAYS-HOW-MUCH-IT-MEASURED-PROOF',
    title: 'CHECK-SAYS-HOW-MUCH-IT-MEASURED proof: import-based test selection, partial observation, and unmeasured baseline/timeout',
    async run(ctx) {
      const workRoot = mkdtempSync(join(ctx.universeRoot, 'check-measured-'));
      try {
        const { repoDir, testPaths } = initSyntheticRepo(workRoot);
        const outsideFailTest = testPaths[OUTSIDE_FAIL_INDEX]!;

        // ── C1: Full import-based selection, green only when all ran with no new failure ──
        const c1Artifacts = join(workRoot, 'artifacts-c1');
        const c1Result = runSelfGateCli(
          repoDir,
          { base: 'main', artifactDir: c1Artifacts },
          {
            ...baseNoopPolicyDeps(),
            runTests: () => ({ status: 0, stdout: '218 pass\n0 fail\n', stderr: '' }),
            runBaseline: () => ({ status: 'pass', log: '' }),
          },
        );
        const c1Summary = JSON.parse(readFileSync(join(c1Artifacts, 'summary.json'), 'utf8')) as {
          verdict: string;
          introduced: number | null;
          unrunImporters: number | null;
        };
        const c1Ok =
          c1Result.testFiles.length === TOTAL_RELATED_TESTS &&
          c1Result.testFiles.includes(outsideFailTest) &&
          c1Result.exitCode === 0 &&
          c1Result.baseline?.introduced === 0 &&
          c1Summary.verdict === 'passed' &&
          c1Summary.introduced === 0 &&
          c1Summary.unrunImporters === 0 &&
          c1Result.lines.includes('unrun importer tests: 0; unresolved relative specifiers: 0') &&
          !c1Result.lines.some((l) => l.startsWith('partial observation:'));

        // ── U1: Replay of #50564 — 218 related tests, same-machine comparison vs main, and a real new failure outside the 30-test cap ──
        const u1Artifacts = join(workRoot, 'artifacts-u1');
        const failTestName = `caller-${OUTSIDE_FAIL_INDEX} > detects regression`;
        let u1BaselineFiles: string[] = [];
        let u1BaselineRef = '';
        const u1FullResult = runSelfGateCli(
          repoDir,
          { base: 'main', artifactDir: u1Artifacts },
          {
            ...baseNoopPolicyDeps(),
            runTests: (_cwd, files) => {
              if (files.includes(outsideFailTest)) {
                return {
                  status: 1,
                  stdout: `${outsideFailTest}:\n(fail) ${failTestName}\n1 fail\n`,
                  stderr: '',
                };
              }
              return { status: 0, stdout: '', stderr: '' };
            },
            runBaseline: (_cwd, files, baseRef): BaselineProcessResult => {
              u1BaselineFiles = [...files];
              u1BaselineRef = baseRef;
              return { status: 'pass', log: '' };
            },
          },
        );
        const u1Summary = JSON.parse(readFileSync(join(u1Artifacts, 'summary.json'), 'utf8')) as {
          verdict: string;
          introduced: number | null;
          unrunImporters: number | null;
        };
        const u1FullOk =
          u1FullResult.testFiles.length === TOTAL_RELATED_TESTS &&
          u1FullResult.testFiles.includes(outsideFailTest) &&
          u1BaselineRef === 'main' &&
          u1BaselineFiles.length === TOTAL_RELATED_TESTS &&
          u1FullResult.exitCode === 1 &&
          u1FullResult.baseline?.introduced === 1 &&
          u1Summary.verdict === 'failed' &&
          u1Summary.introduced === 1;

        // ── C2 & E1: Incomplete run / short test list — reports measured/missing counts & names, not plain green, rejected by landing entries ──
        const c2Artifacts = join(workRoot, 'artifacts-c2');
        const omittedTests = ['test/caller-002.test.ts', 'test/caller-003.test.ts', 'test/caller-004.test.ts'];
        const c2Result = runSelfGateCli(
          repoDir,
          {
            base: 'main',
            artifactDir: c2Artifacts,
            alwaysInclude: ['test/caller-000.test.ts', 'test/caller-001.test.ts', 'test/missing-short-list.test.ts'],
          },
          {
            ...baseNoopPolicyDeps(),
            exists: (path) => !omittedTests.includes(path) && existsSync(join(repoDir, path)),
            runTests: () => ({ status: 0, stdout: '', stderr: '' }),
            runBaseline: () => ({ status: 'pass', log: '' }),
          },
        );
        const c2Summary = JSON.parse(readFileSync(join(c2Artifacts, 'summary.json'), 'utf8')) as {
          verdict: string;
          verdictLine?: string;
          exitCode: number;
          introduced: number | null;
          unknown: number | null;
          preconditionUnmet: number | null;
          unrunImporters: number | null;
        };
        const c2PartialLine = c2Result.lines.find((l) => l.startsWith('partial observation:')) ?? '';
        const c2UnrunLine = c2Result.lines.find((l) => l.startsWith('unrun importer tests:')) ?? '';
        const c2AlwaysLine = c2Result.lines.find((l) => l.startsWith('always include:')) ?? '';

        const prCacheRejection = decidePrGateCache({
          summary: {
            base40: MAIN_SHA,
            head40: HEAD_SHA,
            verdict: c2Summary.verdict,
            exitCode: c2Summary.exitCode,
            introduced: c2Summary.introduced,
            unknown: c2Summary.unknown,
            preconditionUnmet: c2Summary.preconditionUnmet,
            unrunImporters: c2Summary.unrunImporters,
            remoteHost: 'msb1',
            cohort: c2Result.testFiles,
          },
          head: HEAD_SHA,
          main: MAIN_SHA,
          singlePr: true,
          baseAncestorOfHead: true,
          baseAncestorOfMain: true,
          mainChangedFiles: [],
          inertDocsAddedOnly: true,
          affectedTests: [],
          sourceDependencyOverlap: false,
        });
        const timeoutArtifactJson = JSON.stringify({
          schema: 'train-timeout-attribution/v1',
          base: MAIN_SHA,
          head: HEAD_SHA,
          failures: [],
        });
        const trainRejection = decideTrainVerdict({
          base: MAIN_SHA,
          head: HEAD_SHA,
          changedPaths: {
            source: 'git-diff',
            complete: true,
            base: MAIN_SHA,
            head: HEAD_SHA,
            paths: ['src/core/target.ts'],
            diffOutput: DIFF_OUTPUT,
            artifactSha256: sha256Hex(DIFF_OUTPUT),
          },
          batch: {
            base: MAIN_SHA,
            head: HEAD_SHA,
            complete: true,
            exit: c2Summary.exitCode,
            introduced: c2Summary.introduced ?? 0,
            unknown: c2Summary.unknown ?? 0,
            preconditionUnmet: c2Summary.preconditionUnmet ?? 0,
            unrunImporters: c2Summary.unrunImporters ?? 0,
            typecheck: 'pass',
            alwaysRatchets: 'pass',
            preexisting: 0,
            timeouts: 0,
            timeoutEvidence: {
              source: 'gate-artifact',
              artifactSha256: sha256Hex(timeoutArtifactJson),
              artifactJson: timeoutArtifactJson,
              complete: true,
              base: MAIN_SHA,
              head: HEAD_SHA,
              failures: [],
            },
          },
        });
        const c2Ok =
          c2AlwaysLine === 'always include: 2/3 (added 0 · missing: test/missing-short-list.test.ts)' &&
          c2Result.testFiles.length === TOTAL_RELATED_TESTS - omittedTests.length &&
          c2UnrunLine.startsWith('unrun importer tests: 3 (') &&
          c2UnrunLine.includes('test/caller-002.test.ts') &&
          c2UnrunLine.includes('test/caller-003.test.ts') &&
          c2UnrunLine.includes('test/caller-004.test.ts') &&
          c2PartialLine === 'partial observation: 3 unrun importer tests; tests: pass (215 files)' &&
          c2Summary.verdictLine === 'partial observation: 3 unrun importer tests; tests: pass (215 files)' &&
          c2Summary.unrunImporters === 3 &&
          prCacheRejection.decision === 'full' &&
          prCacheRejection.reason === 'author-gate-unmeasured-or-incomplete' &&
          trainRejection.verdict === 'fail';

        // ── E2: Missing main baseline or shard timeout -> unmeasured, not green and not red ──
        const e2BaselineArtifacts = join(workRoot, 'artifacts-e2-baseline');
        const e2BaselineResult = runSelfGateCli(
          repoDir,
          { base: 'main', artifactDir: e2BaselineArtifacts },
          {
            ...baseNoopPolicyDeps(),
            runTests: () => ({
              status: 1,
              stdout: `${testPaths[0]}:\n(fail) caller-000 > fails\n1 fail\n`,
              stderr: '',
            }),
            runBaseline: () => ({
              status: 'unknown',
              unknownReason: 'infrastructure-failure',
              childResponsibility: 'none',
              log: 'baseline worktree unavailable',
            }),
          },
        );
        const e2BaselineLine = e2BaselineResult.lines.find((l) => l.includes('[gate-baseline]')) ?? '';

        const e2ShardArtifacts = join(workRoot, 'artifacts-e2-shard');
        const e2ShardResult = runSelfGateCli(
          repoDir,
          { base: 'main', shards: 2, artifactDir: e2ShardArtifacts },
          {
            ...baseNoopPolicyDeps(),
            runShards: (_cwd, files) => ({
              shards: [{ id: 'shard-0', files: [...files], plannedRssMb: 100, plannedSeconds: 1 }],
              attempts: [{
                shardId: 'shard-0',
                attempt: 1,
                currentExitCode: null,
                currentSignal: 'SIGTERM',
                baselineExitCode: 0,
                baselineSignal: null,
              }],
              aggregate: {
                status: 'unmeasured',
                retryShardIds: ['shard-0'],
              },
              reason: 'shard-0 timed out after 300000ms',
              unmeasuredByShard: { 'shard-0': 'timed out' },
            }),
          },
        );
        const e2ShardSummary = JSON.parse(readFileSync(join(e2ShardArtifacts, 'summary.json'), 'utf8')) as {
          verdict: string;
          introduced: number | null;
          unknown: number | null;
        };
        const e2Ok =
          e2BaselineResult.exitCode === 1 &&
          e2BaselineResult.baseline?.introduced === 0 &&
          e2BaselineResult.baseline?.unknown === 1 &&
          e2BaselineLine.includes('introduced=uncomputed') &&
          e2ShardResult.exitCode === 1 &&
          e2ShardResult.baseline === undefined &&
          e2ShardSummary.verdict === 'unmeasured' &&
          e2ShardSummary.introduced === null &&
          e2ShardSummary.unknown === null &&
          e2ShardResult.lines.some((l) => l.startsWith('shards: unmeasured ('));

        const observed = {
          C1: c1Ok,
          U1: u1FullOk,
          C2_E1: c2Ok,
          E2: e2Ok,
          c1TestCount: c1Result.testFiles.length,
          u1TestCount: u1FullResult.testFiles.length,
          u1Introduced: u1FullResult.baseline?.introduced ?? null,
          c2UnrunLine,
          c2PartialLine,
          prCacheRejection: prCacheRejection.reason,
          trainRejection: trainRejection.verdict,
          e2BaselineLine,
          e2ShardVerdict: e2ShardSummary.verdict,
          shortCap: SHORT_CAP,
        };
        ctx.recorder.event('sup:check-says-how-much-it-measured', observed);

        const failures: string[] = [];
        if (!c1Ok) failures.push(`C1 failed: testFiles=${c1Result.testFiles.length} exit=${c1Result.exitCode} baseline=${JSON.stringify(c1Result.baseline)}`);
        if (!u1FullOk) failures.push(`U1 failed: testFiles=${u1FullResult.testFiles.length} exit=${u1FullResult.exitCode} baseline=${JSON.stringify(u1FullResult.baseline)}`);
        if (!c2Ok) failures.push(`C2/E1 failed: always=${c2AlwaysLine} unrun=${c2UnrunLine} partial=${c2PartialLine} prCache=${prCacheRejection.reason} train=${trainRejection.verdict}`);
        if (!e2Ok) failures.push(`E2 failed: baselineExit=${e2BaselineResult.exitCode} baselineLine=${e2BaselineLine} shardVerdict=${e2ShardSummary.verdict}`);

        const allConditionsOk = c1Ok && u1FullOk && c2Ok && e2Ok;
        return allConditionsOk ? { ok: true } : simWorldFailure(failures.join('\n'), failures[0]!);
      } finally {
        if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
      }
    },
  },
];
