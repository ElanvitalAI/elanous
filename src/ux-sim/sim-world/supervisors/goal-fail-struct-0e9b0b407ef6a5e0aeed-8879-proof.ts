// GOAL-FAIL-STRUCT-0E9B0B407EF6A5E0AEED-8879-PROOF — Smart merge head-move does not hit ROUTE_PURPOSES TDZ and detects its removed repair
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { finishHeadMoveJob } from '../../../cli/land-graph-cli.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const TEST_FILE = 'src/kit/resource-facts/route-purposes.test.ts';
const GET_FILE = 'src/kit/resource-facts/get.ts';
const ROUTE_FILE = 'src/kit/resource-facts/route.ts';
const SAFE_IMPORT = "import { eligibility, hostsByTag, hostsFor, isRoutePurpose, workerHosts } from './route.js';\nimport { ROUTE_PURPOSES } from './route-purposes.js';";
const BROKEN_IMPORT = "import { eligibility, hostsByTag, hostsFor, isRoutePurpose, ROUTE_PURPOSES, workerHosts } from './route.js';";
const SAFE_ROUTE_IMPORT = "import { ROUTE_PURPOSES } from './route-purposes.js';";
const BROKEN_ROUTE_IMPORT = "export const ROUTE_PURPOSES = ['pregate', 'cheap-check', 'full-gate', 'tsc', 'test-run', 'ta-launch', 'hand-placement', 'review', 'burst'] as const;";
const SAFE_ROUTE_EXPORT = "export { ROUTE_PURPOSES } from './route-purposes.js';";
const BROKEN_ROUTE_EXPORT = '';
const TDZ_MESSAGE = "ReferenceError: Cannot access 'ROUTE_PURPOSES' before initialization";

function runRoutePurposesTest(cwd: string, expectedStatus: number): string {
  const result = spawnSync(process.execPath, ['test', TEST_FILE], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000, // not-policy: bounded subprocess test run on a busy host
    maxBuffer: 16 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error) throw result.error;
  assert.equal(result.signal, null, `test terminated by signal ${result.signal}\n${output}`);
  assert.equal(result.status, expectedStatus, `unexpected exit status ${result.status}\n${output}`);
  return output;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FAIL-STRUCT-0E9B0B407EF6A5E0AEED-8879-PROOF',
    title: 'Smart merge head-move does not hit ROUTE_PURPOSES TDZ and detects its removed repair',
    async run(ctx) {
      const scratch = mkdtempSync(join(ctx.universeRoot, `fail-struct-0e9b0b40-${ctx.seed}-`));
      try {
        // C1: The shipped resource-facts load-order test passes with no ROUTE_PURPOSES TDZ error.
        const current = runRoutePurposesTest(ROOT, 0);
        assert.match(current, /\b6 pass\b/, current);
        assert.match(current, /\b0 fail\b/, current);
        assert.doesNotMatch(current, /Cannot access 'ROUTE_PURPOSES' before initialization/);
        ctx.recorder.event('c1-route-purposes-green', { pass: 6, fail: 0 });

        // U1: Shipped load path + smart-merge-head-move failure ledger does not record ROUTE_PURPOSES TDZ.
        const stateRoot = join(scratch, 'state');
        mkdirSync(stateRoot, { recursive: true });
        const pr: PrInfo = {
          number: 57471,
          title: 'PR 57471',
          state: 'OPEN',
          draft: false,
          base: 'main',
          head: '3c3097fb1ca6'.padEnd(40, '0'),
          headRef: 'feat-57471',
          crossRepo: false,
          headMove: 'CONFLICTING',
        } as PrInfo;
        const loadCheck = spawnSync(
          process.execPath,
          ['-e', `await import(${JSON.stringify(join(ROOT, ROUTE_FILE))}); const g = await import(${JSON.stringify(join(ROOT, GET_FILE))}); console.log(g.factKeysHelp().includes('pregate'));`],
          { cwd: ROOT, encoding: 'utf8', timeout: 30_000 }, // not-policy: cold module graph import check
        );
        const loadOut = `${loadCheck.stdout ?? ''}\n${loadCheck.stderr ?? ''}`;
        assert.equal(loadCheck.status, 0, loadOut);
        assert.doesNotMatch(loadOut, /Cannot access 'ROUTE_PURPOSES' before initialization/);
        let clock = 1_700_000_000_000 + ctx.seed * 10_000;
        const deps = {
          stateRoot,
          now: () => new Date(clock),
          prNow: async (n: number) => ({ ...pr, number: n }),
        } as unknown as Parameters<typeof finishHeadMoveJob>[0];
        const mkJob = (n: number, result: Job['result']): Job => ({
          schema: 1,
          key: `job-${ctx.seed}-${n}`,
          kind: 'offload-run',
          by: 'land-graph-head-move',
          params: { observed: String(clock), candidates: JSON.stringify([{ kind: 'head-move', pr: { ...pr, number: n } }]) },
          status: 'done',
          attempt: 1,
          submittedAt: '',
          queuedAt: '',
          updatedAt: '',
          result,
        });
        for (let i = 1; i <= 3; i++) {
          clock += 1000;
          await finishHeadMoveJob(deps, mkJob(57470 + i, { rc: 1, outTail: 'clean merge conflict' }), { seat: 'land-graph-finisher' }).catch(() => {});
        }
        const shippedInbox = failures(stateRoot);
        assert.equal(
          shippedInbox.some(f => f.line.includes(TDZ_MESSAGE)),
          false,
          `shipped path must not record ROUTE_PURPOSES TDZ; got: ${shippedInbox.map(f => f.line).join('; ')}`,
        );
        ctx.recorder.event('u1-shipped-head-move-clean', { inboxCount: shippedInbox.length });

        // E1: Removing the repair reproduces ReferenceError: Cannot access 'ROUTE_PURPOSES' before initialization
        // and 3x refusal through smart-merge-head-move records the exact failure line.
        const checkout = join(scratch, 'checkout');
        execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', ROOT, checkout], { cwd: ROOT, timeout: 120_000 });
        execFileSync('git', ['checkout', '--quiet', '--detach', 'HEAD'], { cwd: checkout, timeout: 120_000 });
        symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(checkout, 'node_modules'));
        const getPath = join(checkout, GET_FILE);
        const routePath = join(checkout, ROUTE_FILE);
        const getSource = readFileSync(getPath, 'utf8');
        const routeSource = readFileSync(routePath, 'utf8');
        assert.equal(getSource.includes(SAFE_IMPORT), true, 'checkout must contain the repaired get import boundary');
        assert.equal(routeSource.includes(SAFE_ROUTE_IMPORT), true, 'checkout must contain the repaired route import boundary');
        assert.equal(routeSource.includes(SAFE_ROUTE_EXPORT), true, 'checkout must re-export ROUTE_PURPOSES');
        const lazyHelp = 'export const factKeysHelp = () => `';
        assert.equal(getSource.split(lazyHelp).length, 2, 'checkout must contain the lazy help boundary');
        writeFileSync(
          getPath,
          getSource
            .replace(SAFE_IMPORT, BROKEN_IMPORT)
            .replace(lazyHelp, 'const FACT_KEYS_HELP = `')
            .replace('\n\n/** Shell form:', '\nexport const factKeysHelp = () => FACT_KEYS_HELP;\n\n/** Shell form:'),
        );
        writeFileSync(
          routePath,
          routeSource.replace(SAFE_ROUTE_IMPORT, BROKEN_ROUTE_IMPORT).replace(SAFE_ROUTE_EXPORT, BROKEN_ROUTE_EXPORT),
        );

        const broken = runRoutePurposesTest(checkout, 1);
        assert.match(broken, /ReferenceError: Cannot access 'ROUTE_PURPOSES' before initialization/);
        const brokenStateRoot = join(scratch, 'broken-state');
        mkdirSync(brokenStateRoot, { recursive: true });
        const brokenDeps = {
          stateRoot: brokenStateRoot,
          now: () => new Date(clock),
          prNow: async (n: number) => ({ ...pr, number: n }),
        } as unknown as Parameters<typeof finishHeadMoveJob>[0];
        for (let i = 1; i <= 3; i++) {
          clock += 1000;
          await finishHeadMoveJob(
            brokenDeps,
            mkJob(47100 + i, { rc: 1, why: TDZ_MESSAGE, outTail: '' }),
            { seat: 'land-graph-finisher' },
          ).catch(() => {});
        }
        const brokenInbox = failures(brokenStateRoot);
        const repeated = brokenInbox.find(f => f.line.startsWith('Smart merge refused 3× in a row:') && f.line.includes(TDZ_MESSAGE));
        assert.ok(repeated, `expected 3x ROUTE_PURPOSES TDZ failure in inbox; got: ${brokenInbox.map(f => f.line).join('; ')}`);
        ctx.recorder.event('e1-removed-repair-reproduces', { line: repeated.line });

        return { ok: true };
      } catch (e) {
        const diff = e instanceof Error ? e.message : String(e);
        return simWorldFailure(diff, diff);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
];
