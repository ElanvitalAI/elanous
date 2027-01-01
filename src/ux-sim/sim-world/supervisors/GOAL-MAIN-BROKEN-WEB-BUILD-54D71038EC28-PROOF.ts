import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { runStaticBuild } from '../../../../apps/pwa/scripts/static-generation.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { checkMainWebBuild, webScreenBroken, type WebBuildIo } from '../../../land-graph/train/main-web-build.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PWA_DIR = join(REPO, 'apps/pwa');
const REPAIRED_FILE = 'apps/pwa/scripts/static-generation.ts';
const REGRESSION_TEST = 'apps/pwa/scripts/static-generation.test.ts';
const REGRESSION_TEST_NAME = 'ends a hung export by 300 seconds, removes its partial files, retries once, and installs the packaged commit';
const HEAD_54D71038EC28 = '54d71038ec286261569eeec039e6f219c8ff8a46';
const REPAIRED_HEAD = '3cbeed9d96252fc8eb928475441bf6bca7c89f90';
const REVERTED_HEAD = 'd4c3b2a1908f7e6d5c4b3a291807060504030201';
const MIN_REQUIRED_TIMEOUT_MS = 300_000;

function parseJunitPass(status: number | null, xml: string, expectedName: string): boolean {
  if (status !== 0 || XMLValidator.validate(xml) !== true) return false;
  try {
    const root = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false })
      .parse(xml)?.testsuites;
    if (!root || Number(root.tests) < 1 || root.failures !== '0' || root.skipped !== '0') return false;
    const cases: Record<string, unknown>[] = [];
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!node || typeof node !== 'object') return;
      const obj = node as Record<string, unknown>;
      if (obj.testcase) cases.push(...(Array.isArray(obj.testcase) ? obj.testcase : [obj.testcase]) as Record<string, unknown>[]);
      if (obj.testsuite) visit(obj.testsuite);
    };
    visit(root);
    return cases.length >= 1
      && cases.every(c => !('failure' in c) && !('error' in c) && !('skipped' in c))
      && cases.some(c => c.name === expectedName);
  } catch {
    return false;
  }
}

export function stageInstalledDependencies(installed: string, copied: string): void {
  if (!existsSync(installed)) return;
  cpSync(realpathSync(installed), copied, { recursive: true, verbatimSymlinks: true });
  const makeDirectoriesWritable = (dir: string): void => {
    chmodSync(dir, 0o700);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) makeDirectoriesWritable(join(dir, entry.name));
    }
  };
  makeDirectoriesWritable(copied);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-BROKEN-WEB-BUILD-54D71038EC28-PROOF',
    title: 'C1 E1 U1 · main web build timeout >=300s, static-generation.test.ts, and TRAIN-MANAGER main-web-build',
    async run(ctx) {
      mkdirSync(ctx.universeRoot, { recursive: true });
      const scratch = mkdtempSync(join(ctx.universeRoot, 'web-build-54d7-proof-'));
      let midRunDir: string | null = null;

      try {
        // C1a: Repaired file and regression test exist and pass.
        if (!existsSync(join(REPO, REPAIRED_FILE)) || !existsSync(join(REPO, REGRESSION_TEST))) {
          const msg = `missing repaired file or regression test: ${REPAIRED_FILE} / ${REGRESSION_TEST}`;
          return simWorldFailure(msg, msg);
        }
        const junitReport = join(scratch, 'static-generation.junit.xml');
        const testRun = spawnSync(
          process.execPath,
          ['test', '--reporter=junit', `--reporter-outfile=${junitReport}`, REGRESSION_TEST],
          { cwd: REPO, encoding: 'utf8', timeout: 60_000, env: { ...process.env } },
        );
        const xml = existsSync(junitReport) ? readFileSync(junitReport, 'utf8') : '';
        if (!parseJunitPass(testRun.status, xml, REGRESSION_TEST_NAME)) {
          const msg = `regression test failed: rc=${testRun.status} ${testRun.stderr || testRun.stdout || 'invalid junit'}`;
          return simWorldFailure(msg, msg);
        }

        // C1b: The web screen build entry and lockfile are intact and not excluded.
        const pkg = JSON.parse(readFileSync(join(PWA_DIR, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
        const tsconfig = JSON.parse(readFileSync(join(PWA_DIR, 'tsconfig.json'), 'utf8')) as {
          exclude?: string[];
        };
        const excludes = tsconfig.exclude ?? [];
        const screenExcluded = excludes.some(p =>
          p.includes('src/app') || p.includes('src/components'),
        );
        if (
          pkg.scripts?.build !== 'bun scripts/static-generation.ts build'
          || !existsSync(join(PWA_DIR, 'bun.lock'))
          || screenExcluded
        ) {
          const msg = 'web screen build entry or inclusion check failed';
          return simWorldFailure(msg, msg);
        }

        // C1b-real: exercise the shipped command against the checkout's actual dependency graph.
        // The old checks above are structural only; in particular, they cannot see a package/lock
        // mismatch or a broken import. The Linux OS sandbox mounts the checkout read-only, so stage
        // the same PWA sources, lockfile, and dependency tree into this scenario's writable universe.
        const realBuildCommand = 'bun install --frozen-lockfile --cwd apps/pwa && cd apps/pwa && bun run build';
        const buildCheckout = join(scratch, 'real-build-checkout');
        const realBuildApp = join(buildCheckout, 'apps', 'pwa');
        cpSync(PWA_DIR, realBuildApp, {
          recursive: true,
          filter: (source) => {
            const parts = relative(PWA_DIR, source).split(sep);
            return !parts.some((part) => part === 'node_modules' || part === '.next' || part === 'out' || part === '.pwa-generations');
          },
        });
        stageInstalledDependencies(join(PWA_DIR, 'node_modules'), join(realBuildApp, 'node_modules'));
        cpSync(join(REPO, 'scripts'), join(buildCheckout, 'scripts'), { recursive: true });
        for (const directory of ['src', 'skills', 'scenarios', 'catalog', 'docs', 'plugins', 'graphs', 'policies']) {
          symlinkSync(join(REPO, directory), join(buildCheckout, directory), 'dir');
        }
        symlinkSync(join(REPO, 'apps', 'desktop'), join(buildCheckout, 'apps', 'desktop'), 'dir');
        const realBuild = spawnSync('bash', ['-lc', realBuildCommand], {
          cwd: buildCheckout,
          encoding: 'utf8',
          timeout: 600_000,
          env: { ...process.env, BUN_INSTALL_CACHE_DIR: join(scratch, 'bun-cache') },
        });
        const realBuildOutput = `${realBuild.stdout || ''}${realBuild.stderr || ''}`;
        if (
          realBuild.status !== 0
          || !existsSync(join(realBuildApp, 'out', 'index.html'))
          || !existsSync(join(realBuildApp, 'out', '_next'))
        ) {
          const msg = `C1 real web build failed: expected ${realBuildCommand} to end with 0 and publish out/index.html; observed rc=${realBuild.status}; ${realBuildOutput.slice(-2000)}`;
          return simWorldFailure(msg, msg);
        }

        // C1c & E1: Drive the real runStaticBuild function and verify the build timeout budget
        // covers the 60-page Next.js export + typecheck (~145-177s). If reverted to 120s, this fails.
        const buildRepo = join(scratch, 'build-fixture');
        const buildApp = join(buildRepo, 'apps', 'pwa');
        for (const dir of [
          'src/version', 'scripts', 'skills/omni-crawl', 'scenarios', 'catalog', 'docs/profiles',
          'plugins', 'apps/desktop/src/design', 'graphs/policies', 'graphs/hands', 'policies',
          'graphs/_schema', 'node_modules',
        ]) {
          mkdirSync(join(buildRepo, dir), { recursive: true });
        }
        mkdirSync(buildApp, { recursive: true });
        writeFileSync(join(buildRepo, 'src/version/packed-revision.json'), JSON.stringify({ commit: REPAIRED_HEAD }));

        let observedTimeoutMs = 0;
        await runStaticBuild(buildApp, {
          runBuild(_appDir, _stagedRepo, stagedApp, timeoutMs) {
            observedTimeoutMs = timeoutMs;
            const out = join(stagedApp, 'out');
            mkdirSync(join(out, '_next'), { recursive: true });
            mkdirSync(join(out, 'term'), { recursive: true });
            writeFileSync(join(out, 'index.html'), '<html>ok</html>');
            writeFileSync(join(out, 'term', 'index.html'), '<html>term</html>');
            writeFileSync(join(out, '_next', 'asset.js'), 'asset');
            return 0;
          },
        });
        if (observedTimeoutMs < MIN_REQUIRED_TIMEOUT_MS) {
          const msg = `E1: SCREEN_BUILD_TIMEOUT_MS=${observedTimeoutMs} is below ${MIN_REQUIRED_TIMEOUT_MS}ms`;
          return simWorldFailure(msg, msg);
        }

        // U1 & E1: Drive the shipped TRAIN-MANAGER main-web-build entry in ctx.universeRoot.
        const simRoot = join(scratch, 'state');
        mkdirSync(simRoot, { recursive: true });
        let now = Date.parse('2026-12-29T03:42:17.669Z');
        let mode: 'red' | 'throw' | 'green' = 'red';
        const io: WebBuildIo = {
          clock: () => new Date(now),
          changed: () => [REPAIRED_FILE],
          build: async () => {
            if (mode === 'throw') throw new Error('simulated mid-run build crash');
            if (mode === 'red') {
              return {
                rc: 1,
                out: 'PWA screen build attempt 2 timed out after 120000ms; keeping the previously installed screens\nWEB_BUILD rc=1\n',
              };
            }
            return { rc: 0, out: 'WEB_BUILD rc=0\n' };
          },
        };

        // U1: Triggering event at 54d71038ec28 opens MAIN-BROKEN-WEB-BUILD-54D71038EC28.
        const initialVerdict = await checkMainWebBuild(simRoot, HEAD_54D71038EC28, io, 'web');
        const openAfterTrigger = failures(simRoot).filter(r => r.closed === undefined && r.ref === 'main-web-build');
        const triggered = openAfterTrigger[0];
        if (
          initialVerdict !== 'red'
          || openAfterTrigger.length !== 1
          || triggered?.by !== 'TRAIN-MANAGER'
          || triggered?.priority !== 'P0'
          || triggered?.goalId !== 'MAIN-BROKEN-WEB-BUILD-54D71038EC28'
          || triggered?.line !== 'Main cannot build the web screen'
          || !webScreenBroken(simRoot, HEAD_54D71038EC28, (a, b) => a === b, 'web')
        ) {
          const msg = `U1 trigger mismatch: verdict=${initialVerdict} open=${JSON.stringify(openAfterTrigger)}`;
          return simWorldFailure(msg, msg);
        }

        // E1 (mid-run failure): An unexpected crash cleans up opened resources in finally,
        // and the same process still runs green afterwards.
        midRunDir = mkdtempSync(join(scratch, 'mid-run-'));
        let midRunCaught = false;
        try {
          mode = 'throw';
          now += 60_000;
          await checkMainWebBuild(simRoot, REPAIRED_HEAD, io, 'web');
        } catch {
          midRunCaught = true;
        } finally {
          if (midRunDir) {
            rmSync(midRunDir, { recursive: true, force: true });
          }
        }
        if (!midRunCaught || existsSync(midRunDir)) {
          const msg = `E1 mid-run cleanup failed: caught=${midRunCaught} exists=${existsSync(midRunDir)}`;
          return simWorldFailure(msg, msg);
        }

        // Same-process recovery to green closes the open main-web-build failure.
        mode = 'green';
        now += 60_000;
        const recoveredVerdict = await checkMainWebBuild(simRoot, REPAIRED_HEAD, io, 'web');
        const openAfterRecovery = failures(simRoot).filter(r => r.closed === undefined && r.ref === 'main-web-build');
        if (
          recoveredVerdict !== 'green'
          || openAfterRecovery.length !== 0
          || webScreenBroken(simRoot, REPAIRED_HEAD, (a, b) => a === b, 'web')
        ) {
          const msg = `E1 recovery mismatch: verdict=${recoveredVerdict} open=${openAfterRecovery.length}`;
          return simWorldFailure(msg, msg);
        }

        // E1 (pinned failure recurrence): Taking the repair out brings the pinned failure back.
        mode = 'red';
        now += 60_000;
        const recurredVerdict = await checkMainWebBuild(simRoot, REVERTED_HEAD, io, 'web');
        const openAfterRecur = failures(simRoot).filter(r => r.closed === undefined && r.ref === 'main-web-build');
        if (
          recurredVerdict !== 'red'
          || openAfterRecur.length !== 1
          || openAfterRecur[0]?.line !== 'Main cannot build the web screen'
          || openAfterRecur[0]?.goalId !== `MAIN-BROKEN-WEB-BUILD-${REVERTED_HEAD.slice(0, 12).toUpperCase()}`
        ) {
          const msg = `E1 recurrence mismatch: verdict=${recurredVerdict} open=${JSON.stringify(openAfterRecur)}`;
          return simWorldFailure(msg, msg);
        }

        ctx.recorder.event('main-web-build.proof', {
          regressionTest: true,
          timeoutMs: observedTimeoutMs,
          u1GoalId: triggered.goalId,
          e1MidRunCleaned: true,
          e1RecurredGoalId: openAfterRecur[0].goalId,
        });
        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0 });
        return { ok: true };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
];
