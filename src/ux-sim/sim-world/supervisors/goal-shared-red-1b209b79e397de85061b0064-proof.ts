// GOAL-SHARED-RED-1B209B79E397DE85061B0064-PROOF — Other labels land normally through the real PR landing path.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runPrLand, type PrLandDeps, type PrLandOpts } from '../../../cli/pr-cli.js';
import type { HeavyRemoteInput, HeavyRemoteResult } from '../../../cli/pr-land-heavy-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR_URL = 'https://github.com/example/repo/pull/26022';
const passingHeavyRemote: (input: HeavyRemoteInput) => HeavyRemoteResult = (input) => ({
  ok: true,
  source: 'remote',
  elapsedMs: 0,
  evidencePath: `${input.pr}.json`,
  host: 'sim-supervisor',
});

function landWithLabels(ctx: Parameters<SimWorldScenario['run']>[0], labels: string) {
  const lines: string[] = [];
  let merges = 0;
  const deps: PrLandDeps = {
    prodFreezeRoot: join(ctx.universeRoot, 'freeze'),
    currentBranch: () => 'feat/guard',
    resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
    run: (command, args) => {
      if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
      if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : args[2] === 'origin/main' ? 'b'.repeat(40) : join(ctx.universeRoot, 'guard-test') };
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
    runHeavyRemote: passingHeavyRemote,
    listOpenPrs: () => [],
    out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    manager: {
      findPrForBranchOutcome: () => ({ status: 'NOT_FOUND' }),
      upsertPr: () => ({ ok: true, url: PR_URL, reused: true }),
      mergePrOutcome: () => { merges++; return { ok: true, kind: 'merged' }; },
    } as unknown as PrLandDeps['manager'],
  };
  const run = runPrLand({ body: 'Human-requested atomic PR landing.', ...({} satisfies PrLandOpts) }, deps);
  return run.then(code => ({ code, merges, lines }));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-1B209B79E397DE85061B0064-PROOF',
  title: 'Other labels land normally through the real PR landing path',
  async run(ctx) {
    mkdirSync(join(ctx.universeRoot, 'freeze'), { recursive: true });
    const previousTrack = process.env.ELANOUS_TRACK;
    process.env.ELANOUS_TRACK = 'OP';
    try {
      const normal = await landWithLabels(ctx, 'elanous:harvestable\n');
      const c1 = normal.code === 0 && normal.merges === 1;

      // Counterfactual red evidence: the protected bench label is refused by the same real door.
      const refused = await landWithLabels(ctx, 'elanous:bench\n');
      const redLine = refused.lines.find(line => line.startsWith('✗ bench-guard: #26022')) ?? '';
      const refusalIsNotSuccess = refused.code === 1 && refused.merges === 0 && redLine.length > 0;
      ctx.recorder.event('shared-red.checked', { c1, normalCode: normal.code, normalMerges: normal.merges, redLine, refusalIsNotSuccess });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: c1 && refusalIsNotSuccess ? 2 : 0, hints: 0, calls: 2, costUsd: 0, timeMs: 0 });
      if (!c1) return simWorldFailure(`other label did not land: code=${normal.code} merges=${normal.merges} lines=${normal.lines.join(' | ')}`);
      if (!refusalIsNotSuccess) return simWorldFailure(`bench counterfactual was not refused: code=${refused.code} merges=${refused.merges} lines=${refused.lines.join(' | ')}`);
      return { ok: true };
    } finally {
      if (previousTrack === undefined) delete process.env.ELANOUS_TRACK;
      else process.env.ELANOUS_TRACK = previousTrack;
    }
  },
}];
