// GOAL-SHARED-RED-37FE258BD3D42D15227A05CB-PROOF — An existing bench-labelled PR is refused before upsert touches it
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runPrLand as realRunPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const PR_URL = 'https://github.com/example/repo/pull/26022';
const REGRESSION_TEST = 'an existing bench-labelled PR is refused before upsert touches it';

async function runLandCase(universeRoot: string, labels: string) {
  const freezeRoot = join(universeRoot, 'freeze');
  const stateDir = join(universeRoot, 'state');
  const ledgerDir = join(universeRoot, 'ledger');
  mkdirSync(freezeRoot, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });

  const saved = {
    stateDir: process.env.ELANOUS_STATE_DIR,
    track: process.env.ELANOUS_TRACK,
    trainRunner: process.env.ELANOUS_TRAIN_RUNNER,
    ledger: process.env.RESOURCE_FACTS_LEDGER,
    policy: process.env.RESOURCE_FACTS_POLICY,
  };
  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.RESOURCE_FACTS_LEDGER = join(ledgerDir, 'events.jsonl');
  process.env.RESOURCE_FACTS_POLICY = join(ledgerDir, 'absent-policy.json');
  delete process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_TRAIN_RUNNER;
  recordWorldEvents([{
    event: 'world-actor',
    at: '2026-12-13T00:00:00.000Z',
    by: 'loop:guardian',
    actor: {
      id: 'host:msb1',
      kind: 'host',
      mode: 'owner',
      registered: true,
      host: 'msb1',
      owner: 'RES',
      meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' },
    },
  }], process.env.RESOURCE_FACTS_LEDGER);
  resetResourceFactsCache();
  resetEffectiveInstanceRoot();

  const lines: string[] = [];
  let merges = 0;
  const upserts: Array<{ base?: string }> = [];
  const deps: PrLandDeps = {
    prodFreezeRoot: freezeRoot,
    currentBranch: () => 'feat/guard',
    resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
    run: (command, args) => {
      if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
      if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : args[2] === 'origin/main' ? 'b'.repeat(40) : universeRoot };
      if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: 'src/cli/x.ts\n' };
      if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: 'main\n' };
      if (command === 'gh' && args.includes('labels')) return { ok: true, out: labels };
      return { ok: true, out: '' };
    },
    listUnfinishedRuns: () => [],
    queryRunningRuns: () => { throw new Error('observation unavailable'); },
    runTypecheckGate: () => true,
    runIsolationGate: () => true,
    runMockModuleRestoreGate: () => true,
    runModelHardcodeGate: () => true,
    runDaemonPortGate: () => true,
    runPublicLeakGate: () => 0,
    runExportLeakCheck: () => ({ measured: true, hits: [] }),
    runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
    runTestInterferenceGate: async () => 0,
    runLandGlobalChecks: () => true,
    runAndroidGate: () => true,
    runPwaGate: () => true,
    runIosGate: () => true,
    runHeavyRemote: (input) => ({ ok: true, source: 'remote', elapsedMs: 0, evidencePath: `${input.pr}.json`, host: 'msb1' }),
    listOpenPrs: () => [],
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    manager: {
      findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: PR_URL }),
      upsertPr: (input: { base?: string }) => { upserts.push(input); return { ok: true, url: PR_URL, reused: true }; },
      mergePrOutcome: () => { merges += 1; return { ok: true, kind: 'merged' }; },
    } as unknown as PrLandDeps['manager'],
  };

  try {
    const code = await realRunPrLand({ body: 'Human-requested atomic PR landing.' }, deps);
    return { code, lines, merges, upserts };
  } finally {
    if (saved.stateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved.stateDir;
    if (saved.track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = saved.track;
    if (saved.trainRunner === undefined) delete process.env.ELANOUS_TRAIN_RUNNER; else process.env.ELANOUS_TRAIN_RUNNER = saved.trainRunner;
    if (saved.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved.ledger;
    if (saved.policy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = saved.policy;
    resetResourceFactsCache();
    resetEffectiveInstanceRoot();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-37FE258BD3D42D15227A05CB-PROOF',
    title: 'An existing bench-labelled PR is refused before upsert touches it',
    async run(ctx) {
      const benchResult = await runLandCase(join(ctx.universeRoot, 'bench-case'), 'elanous:bench\n');
      if (benchResult.code !== 1 || benchResult.upserts.length !== 0 || benchResult.merges !== 0) {
        return simWorldFailure(
          `expected bench-labelled PR to be refused before upsert: code=${benchResult.code} upserts=${benchResult.upserts.length} merges=${benchResult.merges}`,
          'bench-labelled PR was not refused before upsert',
        );
      }
      if (!benchResult.lines.some((line) => line.startsWith('✗ bench-guard: #26022'))) {
        return simWorldFailure(
          `expected bench-guard message in output: ${benchResult.lines.join('\n')}`,
          'missing bench-guard refusal message',
        );
      }

      const unrelatedResult = await runLandCase(join(ctx.universeRoot, 'unrelated-case'), 'elanous:harvestable\n');
      if (unrelatedResult.code !== 0 || unrelatedResult.upserts.length !== 1 || unrelatedResult.merges !== 1) {
        return simWorldFailure(
          `expected unrelated PR to upsert and land intact: code=${unrelatedResult.code} upserts=${unrelatedResult.upserts.length} merges=${unrelatedResult.merges}`,
          'unrelated PR did not land intact',
        );
      }

      const testTmp = join(ctx.universeRoot, 'test-tmp');
      mkdirSync(testTmp, { recursive: true });
      // source: 내부 문서 `SIMKIT` — focused child test execution timeout.
      const test = spawnSync(process.execPath, ['test', 'src/cli/pr-cli-base-guard.test.ts', '-t', REGRESSION_TEST], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...process.env, TMPDIR: testTmp },
      });
      const output = `${test.stdout ?? ''}${test.stderr ?? ''}`;
      if (test.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
        return simWorldFailure(`focused regression test failed: ${output}`, 'regression test failed');
      }

      ctx.recorder.event('bench-guard.proof', {
        benchCode: benchResult.code,
        benchUpserts: benchResult.upserts.length,
        unrelatedCode: unrelatedResult.code,
        unrelatedUpserts: unrelatedResult.upserts.length,
        focusedPass: 1,
      });
      return { ok: true };
    },
  },
];
