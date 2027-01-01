// GOAL-SHARED-RED-211B6B1922C39CE8E60E10B0-PROOF — Refuse reused PR whose base is not main before any merge call (exit 1)
// Drives real runPrLand against isolated fake devices in ctx.universeRoot with independent literal assertions.
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PrManager } from '../../../autopilot/pr-manager.js';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { assessRunningRuns } from '../../../self-implement/running-runs.js';
import type { SimWorldScenario } from '../types.js';

const PR_URL = 'https://github.com/example/repo/pull/26022';

function makeFakePrManager() {
  let merges = 0;
  let upserts = 0;
  const manager: PrManager = {
    findPrForBranch: () => PR_URL,
    findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: PR_URL }),
    upsertPr: () => {
      upserts += 1;
      return { ok: true, url: PR_URL, reused: true };
    },
    closePr: () => true,
    mergePr: () => {
      merges += 1;
      return true;
    },
    mergePrOutcome: () => {
      merges += 1;
      return { ok: true, kind: 'merge-exit-0' };
    },
  };
  return {
    manager,
    getMerges: () => merges,
    getUpserts: () => upserts,
  };
}

function makeFakeRun(prBase: string) {
  const statusArgs = 'status --porcelain=v1 -z --untracked-files=all';
  const numstatArgs = 'diff --cached --numstat --no-renames -z';
  return (cmd: string, args: readonly string[]) => {
    const joined = args.join(' ');
    if (cmd === 'git' && joined === 'remote') return { ok: true, out: 'origin\n' };
    if (cmd === 'git' && joined === 'config --get remote.origin.url') return { ok: true, out: 'git@github.com:example/repo.git\n' };
    if (cmd === 'git' && joined === 'rev-parse --verify --quiet refs/remotes/origin/main') return { ok: true, out: 'remote-sha\n' };
    if (cmd === 'git' && joined === statusArgs) return { ok: true, out: '' };
    if (cmd === 'git' && joined === numstatArgs) return { ok: true, out: '' };
    if (cmd === 'git' && joined === 'rev-parse HEAD') return { ok: true, out: 'a'.repeat(40) };
    if (cmd === 'git' && [
      'diff --name-only --no-renames origin/main...HEAD',
      'diff --name-only --no-renames refs/remotes/origin/main...HEAD',
      'diff --name-only HEAD',
    ].includes(joined)) {
      return { ok: true, out: 'src/cli/x.ts\n' };
    }
    if (cmd === 'gh' && args.includes('baseRefName')) return { ok: true, out: `${prBase}\n` };
    if (cmd === 'gh' && args.includes('labels')) return { ok: true, out: '' };
    return { ok: true, out: '' };
  };
}

async function runCase(root: string, name: string, prBase: string) {
  const state = join(root, name, 'state');
  const freezeRoot = join(root, name, 'freeze-root');
  mkdirSync(state, { recursive: true });
  mkdirSync(freezeRoot, { recursive: true });

  const beforeStateDir = process.env.ELANOUS_STATE_DIR;
  const beforeStateSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const beforeTrack = process.env.ELANOUS_TRACK;
  const beforeLedger = process.env.RESOURCE_FACTS_LEDGER;
  const beforePolicy = process.env.RESOURCE_FACTS_POLICY;

  try {
    process.env.ELANOUS_STATE_DIR = state;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    delete process.env.ELANOUS_TRACK;
    process.env.RESOURCE_FACTS_LEDGER = join(state, 'events.jsonl');
    process.env.RESOURCE_FACTS_POLICY = join(state, 'absent-policy.json');

    const { manager, getMerges, getUpserts } = makeFakePrManager();
    const logs: string[] = [];
    const errors: string[] = [];
    const deps: PrLandDeps = {
      prodFreezeRoot: freezeRoot,
      hostName: () => 'msb1',
      currentBranch: () => 'feat/guard',
      resolveBase: () => 'origin/main',
      listUnfinishedRuns: () => [],
      queryRunningRuns: () => assessRunningRuns([], { refs: [], unreadable: [] }),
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
      listOpenPrs: () => [],
      isInteractive: () => false,
      manager,
      run: makeFakeRun(prBase),
      out: {
        log: (line) => logs.push(line),
        error: (line) => errors.push(line),
      },
    };

    const exitCode = await runPrLand({ body: 'Human-requested atomic PR landing.' }, deps);
    return {
      exitCode,
      merges: getMerges(),
      upserts: getUpserts(),
      logs,
      errors,
    };
  } finally {
    if (beforeStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = beforeStateDir;
    if (beforeStateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = beforeStateSource;
    if (beforeTrack === undefined) delete process.env.ELANOUS_TRACK;
    else process.env.ELANOUS_TRACK = beforeTrack;
    if (beforeLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = beforeLedger;
    if (beforePolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY;
    else process.env.RESOURCE_FACTS_POLICY = beforePolicy;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-211B6B1922C39CE8E60E10B0-PROOF',
    title: 'Refuse reused PR whose base is not main before any merge call (exit 1)',
    async run(ctx) {
      // C1: A reused PR whose base is not main ('bench/x') must be refused with exit 1 before any upsert or merge call.
      const refused = await runCase(ctx.universeRoot, 'non-main-base', 'bench/x');
      assert.equal(refused.exitCode, 1, `expected exit 1 for non-main base, got ${refused.exitCode}`);
      assert.equal(refused.merges, 0, `expected 0 merge calls, got ${refused.merges}`);
      assert.equal(refused.upserts, 0, `expected 0 upsert calls, got ${refused.upserts}`);
      assert.equal(
        refused.errors.includes('✗ base-guard: base=bench/x ≠ main · gh pr edit 26022 --base main 뒤 다시'),
        true,
        `expected base-guard error line, got: ${refused.errors.join(' | ')}`,
      );
      assert.equal(
        refused.logs.some((line) => line.startsWith('✓ merge:')),
        false,
        'no merge success line should be emitted when base is not main',
      );

      // E1: Unrelated PR with base 'main' still lands normally with exit 0 and 1 merge call.
      const landed = await runCase(ctx.universeRoot, 'main-base', 'main');
      assert.equal(landed.exitCode, 0, `expected exit 0 for main base, got ${landed.exitCode}`);
      assert.equal(landed.merges, 1, `expected 1 merge call, got ${landed.merges}`);
      assert.equal(
        landed.logs.includes(`✓ merge: squash ${PR_URL} → main`),
        true,
        `expected merge confirmation line, got: ${landed.logs.join(' | ')}`,
      );

      ctx.recorder.event('base-guard.proof', {
        refusedExit: refused.exitCode,
        refusedMerges: refused.merges,
        landedExit: landed.exitCode,
        landedMerges: landed.merges,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 2,
        completed: 2,
        hints: 0,
        calls: 2,
      });
      return { ok: true };
    },
  },
];
