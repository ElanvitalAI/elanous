import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-7B0E858A43B4204C8C81EB58-PROOF',
  title: 'Existing bench PR is refused unchanged',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'bench-pr');
    mkdirSync(root, { recursive: true });
    const ledger = join(root, 'ledger.jsonl');
    const prFile = join(root, 'prs.json');
    const initial = '{"target":{"base":"bench/base-night-x","title":"Keep my title","body":"Keep my body"},"other":{"base":"main","title":"Unrelated change","body":"Leave alone"}}';
    writeFileSync(prFile, initial);
    const saved = { ...process.env };
    process.env.ELANOUS_STATE_DIR = join(root, 'state');
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    process.env.RESOURCE_FACTS_POLICY = join(root, 'absent-policy.json');
    delete process.env.ELANOUS_TRACK;
    delete process.env.ELANOUS_TRAIN_RUNNER;
    recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian', actor: { id: 'host:msb1', kind: 'host', mode: 'owner', registered: true, host: 'msb1', owner: 'RES', meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' } } }], ledger);
    resetResourceFactsCache();
    resetEffectiveInstanceRoot();
    const lines: string[] = [];
    const url = 'https://github.com/example/repo/pull/26022';
    let upserts = 0;
    let merges = 0;
    try {
      const deps: PrLandDeps = {
        prodFreezeRoot: root,
        currentBranch: () => 'feat/guard',
        resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
        run: (command, args) => {
          if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
          if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : args[2] === 'origin/main' ? 'b'.repeat(40) : root };
          if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: 'src/cli/x.ts\n' };
          if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: JSON.parse(readFileSync(prFile, 'utf8')).target.base };
          if (command === 'gh' && args.includes('labels')) return { ok: true, out: '' };
          return { ok: true, out: '' };
        },
        listUnfinishedRuns: () => [],
        queryRunningRuns: () => { throw new Error('observation unavailable'); },
        runTypecheckGate: () => true, runIsolationGate: () => true, runMockModuleRestoreGate: () => true,
        runModelHardcodeGate: () => true, runDaemonPortGate: () => true, runPublicLeakGate: () => 0,
        runExportLeakCheck: () => ({ measured: true, hits: [] }),
        runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
        runTestInterferenceGate: async () => 0, runLandGlobalChecks: () => true,
        runAndroidGate: () => true, runPwaGate: () => true, runIosGate: () => true,
        listOpenPrs: () => [],
        out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
        manager: {
          findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url }),
          upsertPr: () => { upserts++; const prs = JSON.parse(readFileSync(prFile, 'utf8')); prs.target.base = 'main'; prs.target.title = 'changed'; writeFileSync(prFile, JSON.stringify(prs)); return { ok: true, url, reused: true }; },
          mergePrOutcome: () => { merges++; return { ok: true, kind: 'merged' }; },
        } as unknown as PrLandDeps['manager'],
      };
      const code = await runPrLand({ body: 'Human-requested atomic PR landing.' }, deps);
      ctx.recorder.event('bench-pr.result', { code, upserts, merges, lines });
      if (code !== 1 || upserts !== 0 || merges !== 0 || !lines.includes('✗ base-guard: base=bench/base-night-x ≠ main · gh pr edit 26022 --base main 뒤 다시')) return simWorldFailure('bench PR was not refused before upsert', 'bench PR was not refused before upsert');
      const prs = JSON.parse(readFileSync(prFile, 'utf8'));
      if (JSON.stringify(prs.target) !== '{"base":"bench/base-night-x","title":"Keep my title","body":"Keep my body"}') return simWorldFailure('rejected PR changed', 'rejected PR changed');
      if (JSON.stringify(prs.other) !== '{"base":"main","title":"Unrelated change","body":"Leave alone"}') return simWorldFailure('unrelated PR changed', 'unrelated PR changed');
      return { ok: true };
    } finally {
      for (const key of ['ELANOUS_STATE_DIR', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY', 'ELANOUS_TRACK', 'ELANOUS_TRAIN_RUNNER']) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
      resetResourceFactsCache();
      resetEffectiveInstanceRoot();
    }
  },
}];
