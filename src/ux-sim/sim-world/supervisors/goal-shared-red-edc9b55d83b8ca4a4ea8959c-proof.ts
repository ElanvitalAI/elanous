// GOAL-SHARED-RED-EDC9B55D83B8CA4A4EA8959C-PROOF — Verify reusing an existing PR without --base does not pass an inferred base to upsert
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { UpsertPrInput } from '../../../autopilot/pr-manager.js';
import { runPrLand, type PrLandDeps, type PrLandOpts } from '../../../cli/pr-cli.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR_URL = 'https://github.com/example/repo/pull/26022';
const HEAD_SHA = 'a'.repeat(40);
const MAIN_SHA = 'b'.repeat(40);

async function driveReusedPrLand(
  universeRoot: string,
  tag: string,
  prBase: string,
  opts: PrLandOpts,
): Promise<{ code: number; upserts: UpsertPrInput[]; merges: number; lines: string[] }> {
  const repo = join(universeRoot, `repo-${tag}`);
  const freezeRoot = join(universeRoot, `freeze-${tag}`);
  const stateDir = join(universeRoot, `state-${tag}`);
  const ledgerDir = join(universeRoot, `ledger-${tag}`);
  mkdirSync(repo, { recursive: true });
  mkdirSync(freezeRoot, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(ledgerDir, { recursive: true });

  const envKeys = [
    'ELANOUS_STATE_DIR',
    'ELANOUS_TRACK',
    'ELANOUS_MISSION_ID',
    'ELANOUS_SEAT',
    'ELANOUS_TRAIN_RUNNER',
    'RESOURCE_FACTS_LEDGER',
    'RESOURCE_FACTS_POLICY',
  ] as const;
  const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.RESOURCE_FACTS_LEDGER = join(ledgerDir, 'events.jsonl');
  process.env.RESOURCE_FACTS_POLICY = join(ledgerDir, 'absent-policy.json');
  delete process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_MISSION_ID;
  delete process.env.ELANOUS_SEAT;
  delete process.env.ELANOUS_TRAIN_RUNNER;

  recordWorldEvents(
    [{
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
    }],
    process.env.RESOURCE_FACTS_LEDGER,
  );
  resetResourceFactsCache();
  resetEffectiveInstanceRoot();

  const lines: string[] = [];
  const upserts: UpsertPrInput[] = [];
  let merges = 0;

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
          out: args[1] === 'HEAD' ? HEAD_SHA : args[2] === 'origin/main' ? MAIN_SHA : repo,
        };
      }
      if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') {
        return { ok: true, out: 'src/cli/x.ts\n' };
      }
      if (command === 'gh' && args.includes('baseRefName')) {
        return { ok: true, out: `${prBase}\n` };
      }
      if (command === 'gh' && args.includes('labels')) {
        return { ok: true, out: '' };
      }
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
    runHeavyRemote: (input) => ({
      ok: true,
      source: 'remote',
      elapsedMs: 0,
      evidencePath: `${input.pr}.json`,
      host: 'msb1',
    }),
    listOpenPrs: () => [],
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    manager: {
      findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: PR_URL }),
      upsertPr: (input: UpsertPrInput) => {
        upserts.push(input);
        return { ok: true, url: PR_URL, reused: true };
      },
      mergePrOutcome: () => {
        merges++;
        return { ok: true, kind: 'merged' };
      },
    } as unknown as PrLandDeps['manager'],
  };

  try {
    const code = await runPrLand({ cwd: repo, body: 'Human-requested atomic PR landing.', ...opts }, deps);
    return { code, upserts, merges, lines };
  } finally {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    resetResourceFactsCache();
    resetEffectiveInstanceRoot();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-EDC9B55D83B8CA4A4EA8959C-PROOF',
    title: 'Verify reusing an existing PR without --base does not pass an inferred base to upsert',
    async run(ctx) {
      const root = ctx.universeRoot!;
      try {
        // C1 / U1: Reusing an existing PR without --base must not pass an inferred base to upsertPr.
        const omittedBase = await driveReusedPrLand(root, 'omitted', 'main', {});
        assert.equal(
          omittedBase.code,
          0,
          `expected exit 0 when reusing PR without --base, got ${omittedBase.code}: ${omittedBase.lines.join(' | ')}`,
        );
        assert.equal(omittedBase.upserts.length, 1, 'expected exactly one upsertPr call');
        assert.equal(
          omittedBase.upserts[0]!.base,
          undefined,
          `expected upsertPr input.base to be undefined when --base is omitted, got ${String(omittedBase.upserts[0]!.base)}`,
        );
        assert.equal('base' in omittedBase.upserts[0]!, false, 'expected base property to be omitted from upsertPr input');
        assert.equal(omittedBase.merges, 1, 'expected reused PR to merge once');

        // E1a: Explicit --base still passes through to upsertPr.
        const explicitBase = await driveReusedPrLand(root, 'explicit', 'release/x', { base: 'origin/release/x' });
        assert.equal(
          explicitBase.code,
          0,
          `expected exit 0 with explicit --base, got ${explicitBase.code}: ${explicitBase.lines.join(' | ')}`,
        );
        assert.equal(explicitBase.upserts.length, 1, 'expected one upsertPr call for explicit --base');
        assert.equal(explicitBase.upserts[0]!.base, 'origin/release/x', 'expected explicit --base to be passed to upsertPr');

        // E1b: Existing PR on non-main base without --base is refused before upsert touches it.
        const nonMainBase = await driveReusedPrLand(root, 'non-main', 'bench/base-night-x', {});
        assert.equal(nonMainBase.code, 1, 'expected exit 1 when existing PR base differs from main');
        assert.equal(nonMainBase.upserts.length, 0, 'expected upsertPr not to be called when base-guard refuses');
        assert.equal(nonMainBase.merges, 0, 'expected merge not to run when base-guard refuses');

        ctx.recorder.event('shared-red.pr-reuse-base', {
          omittedBasePassed: omittedBase.upserts[0]!.base ?? null,
          explicitBasePassed: explicitBase.upserts[0]!.base ?? null,
          nonMainRefusedUpserts: nonMainBase.upserts.length,
        });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(message, message);
      }
    },
  },
];
