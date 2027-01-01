// GOAL-SHARED-RED-A48629B510E1FAF726A55F8F-PROOF — Verify reusing an existing PR with an explicit --base passes it to upsert
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runPrLand, type PrLandDeps, type PrLandOpts } from '../../../cli/pr-cli.js';
import type { HeavyRemoteInput, HeavyRemoteResult } from '../../../cli/pr-land-heavy-remote.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const PR_URL = 'https://github.com/example/repo/pull/26022';
const TEST_FILE = 'src/cli/pr-cli-base-guard.test.ts';
const TEST_NAME = 'reusing an existing PR with an explicit --base passes it to upsert';

function passingHeavyRemote(input: HeavyRemoteInput): HeavyRemoteResult {
  return {
    ok: true,
    source: 'remote',
    elapsedMs: 0,
    evidencePath: `${input.pr}.json`,
    host: 'msb1',
  };
}

async function runExistingPrLand(
  universeRoot: string,
  prBase: string,
  opts: PrLandOpts,
): Promise<{ code: number; upserts: Array<{ base?: string }>; lines: string[] }> {
  const freezeRoot = join(universeRoot, 'freeze');
  const stateDir = join(universeRoot, 'state');
  const ledgerDir = join(universeRoot, 'ledger');
  mkdirSync(freezeRoot, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });

  const saved = {
    ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
    ELANOUS_TRACK: process.env.ELANOUS_TRACK,
    ELANOUS_TRAIN_RUNNER: process.env.ELANOUS_TRAIN_RUNNER,
    RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER,
    RESOURCE_FACTS_POLICY: process.env.RESOURCE_FACTS_POLICY,
  };

  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.RESOURCE_FACTS_LEDGER = join(ledgerDir, 'events.jsonl');
  process.env.RESOURCE_FACTS_POLICY = join(ledgerDir, 'absent-policy.json');
  delete process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_TRAIN_RUNNER;

  recordWorldEvents([
    {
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
    },
  ], process.env.RESOURCE_FACTS_LEDGER);
  resetResourceFactsCache();
  resetEffectiveInstanceRoot();

  const lines: string[] = [];
  const upserts: Array<{ base?: string }> = [];
  const deps: PrLandDeps = {
    prodFreezeRoot: freezeRoot,
    currentBranch: () => 'feat/guard',
    resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
    run: (command, args) => {
      if (command === 'git' && args[0] === 'remote') {
        return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
      }
      if (command === 'git' && args[0] === 'rev-parse') {
        return {
          ok: true,
          out: args[1] === 'HEAD' ? 'a'.repeat(40) : args[2] === 'origin/main' ? 'b'.repeat(40) : join(universeRoot, 'wt'),
        };
      }
      if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') {
        return { ok: true, out: 'src/cli/x.ts\n' };
      }
      if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: `${prBase}\n` };
      if (command === 'gh' && args.includes('labels')) return { ok: true, out: '' };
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
    runHeavyRemote: passingHeavyRemote,
    listOpenPrs: () => [],
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    manager: {
      findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: PR_URL }),
      upsertPr: (input: { base?: string }) => {
        upserts.push(input);
        return { ok: true, url: PR_URL, reused: true };
      },
      mergePrOutcome: () => ({ ok: true, kind: 'merged' }),
    } as unknown as PrLandDeps['manager'],
  };

  try {
    const code = await runPrLand({ body: 'Human-requested atomic PR landing.', ...opts }, deps);
    return { code, upserts, lines };
  } finally {
    if (saved.ELANOUS_STATE_DIR === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = saved.ELANOUS_STATE_DIR;
    if (saved.ELANOUS_TRACK === undefined) delete process.env.ELANOUS_TRACK;
    else process.env.ELANOUS_TRACK = saved.ELANOUS_TRACK;
    if (saved.ELANOUS_TRAIN_RUNNER === undefined) delete process.env.ELANOUS_TRAIN_RUNNER;
    else process.env.ELANOUS_TRAIN_RUNNER = saved.ELANOUS_TRAIN_RUNNER;
    if (saved.RESOURCE_FACTS_LEDGER === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = saved.RESOURCE_FACTS_LEDGER;
    if (saved.RESOURCE_FACTS_POLICY === undefined) delete process.env.RESOURCE_FACTS_POLICY;
    else process.env.RESOURCE_FACTS_POLICY = saved.RESOURCE_FACTS_POLICY;
    resetResourceFactsCache();
    resetEffectiveInstanceRoot();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-A48629B510E1FAF726A55F8F-PROOF',
    title: 'Verify reusing an existing PR with an explicit --base passes it to upsert',
    async run(ctx) {
      // C1: Reusing an existing PR with an explicit --base passes that --base to upsert.
      const explicitRun = await runExistingPrLand(join(ctx.universeRoot, 'explicit'), 'release/x', { base: 'origin/release/x' });
      const explicitBase = explicitRun.upserts[0]?.base;
      if (explicitRun.code !== 0 || explicitRun.upserts.length !== 1 || explicitBase !== 'origin/release/x') {
        return simWorldFailure(
          `code=${explicitRun.code} upserts=${explicitRun.upserts.length} base=${String(explicitBase)}`,
          'explicit --base was not passed to upsert when reusing an existing PR',
        );
      }
      ctx.recorder.event('explicit-base-passed-to-upsert', { code: explicitRun.code, base: explicitBase });

      // E1: Reusing an existing PR without --base does not pass an inferred base to upsert.
      const implicitRun = await runExistingPrLand(join(ctx.universeRoot, 'implicit'), 'main', {});
      const implicitBase = implicitRun.upserts[0]?.base;
      if (implicitRun.code !== 0 || implicitRun.upserts.length !== 1 || implicitBase !== undefined) {
        return simWorldFailure(
          `code=${implicitRun.code} upserts=${implicitRun.upserts.length} base=${String(implicitBase)}`,
          'omitted --base passed an inferred base to upsert when reusing an existing PR',
        );
      }
      ctx.recorder.event('omitted-base-not-retargeted', { code: implicitRun.code, base: implicitBase ?? null });

      // U1: The named test in src/cli/pr-cli-base-guard.test.ts passes.
      const testRun = spawnSync(process.execPath, ['test', TEST_FILE, '-t', TEST_NAME], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        // source: existing proof scenes (GOAL-FU-MAIN-E26A00537F0D6313FFF6-PROOF.ts)
        timeout: 120_000,
      });
      const testOutput = `${testRun.stdout ?? ''}\n${testRun.stderr ?? ''}`;
      if (testRun.error || testRun.status !== 0 || !/\b1 pass\b/.test(testOutput) || !/\b0 fail\b/.test(testOutput)) {
        return simWorldFailure(
          `exit=${testRun.status} error=${String(testRun.error)}\n${testOutput.slice(-2000)}`,
          'named test did not pass',
        );
      }
      ctx.recorder.event('named-test-passes', { file: TEST_FILE, test: TEST_NAME, pass: 1, fail: 0 });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });

      return { ok: true };
    },
  },
];
