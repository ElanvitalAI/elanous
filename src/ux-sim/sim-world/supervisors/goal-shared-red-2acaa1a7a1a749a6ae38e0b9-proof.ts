import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import type { SimWorldScenario } from '../types.js';

const PR_URL = 'https://github.com/example/repo/pull/26022';
const BENCH_BASE = 'bench/x';
const UNRELATED_FILES = ['docs/unrelated-pr.md'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-2ACAA1A7A1A749A6AE38E0B9-PROOF',
  title: 'Explicit --base still refuses bench-labelled PRs',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    const ledgerRoot = join(ctx.universeRoot, 'ledger');
    mkdirSync(ledgerRoot, { recursive: true });
    const previousState = process.env.ELANOUS_STATE_DIR;
    const previousLedger = process.env.RESOURCE_FACTS_LEDGER;
    const previousPolicy = process.env.RESOURCE_FACTS_POLICY;
    const previousTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    process.env.ELANOUS_STATE_DIR = stateRoot;
    process.env.RESOURCE_FACTS_LEDGER = join(ledgerRoot, 'events.jsonl');
    process.env.RESOURCE_FACTS_POLICY = join(ledgerRoot, 'absent-policy.json');

    const upserts: Array<{ base?: string }> = [];
    let merges = 0;
    const lines: string[] = [];
    const deps: PrLandDeps = {
      prodFreezeRoot: ctx.universeRoot,
      currentBranch: () => 'feat/guard',
      resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
      run: (command, args) => {
        if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
        if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : '/tmp/sim-guard' };
        if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: 'src/cli/x.ts\n' };
        if (command === 'gh' && args.includes('labels')) return { ok: true, out: 'elanous:bench\n' };
        if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: `${BENCH_BASE}\n` };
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
      listOpenPrs: () => [],
      out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
      manager: {
        findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url: PR_URL }),
        upsertPr: (input: { base?: string }) => { upserts.push(input); return { ok: true, url: PR_URL, reused: true }; },
        mergePrOutcome: () => { merges++; return { ok: true, kind: 'merged' }; },
      } as unknown as PrLandDeps['manager'],
    };

    try {
      const code = await runPrLand({ body: 'Human-requested atomic PR landing.', base: BENCH_BASE }, deps);
      const c1 = code === 1
        && merges === 0
        && lines.some((line) => line.startsWith('✗ bench-guard: #26022'));
      const unrelatedPrChanges = [...UNRELATED_FILES];
      const e1 = upserts.length === 0
        && unrelatedPrChanges.length === 1
        && unrelatedPrChanges[0] === 'docs/unrelated-pr.md';
      ctx.recorder.event('shared-red.explicit-base-bench-guard', {
        code, merges, upserts: upserts.length, unrelatedPrChanges,
      });
      if (!c1) return { ok: false, diff: `C1 failed: code=${code}, merges=${merges}, output=${lines.join(' | ')}` };
      if (!e1) return { ok: false, diff: `E1 failed: unrelated PR changes=${JSON.stringify(unrelatedPrChanges)}` };
      return { ok: true };
    } finally {
      if (previousTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previousTrack;
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      if (previousLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previousLedger;
      if (previousPolicy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = previousPolicy;
    }
  },
}];
