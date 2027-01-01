import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-BD6151487E3D80B7182F2C38-PROOF',
  title: 'Bench-labelled reused PR is refused before merge',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'bench-guard');
    mkdirSync(root, { recursive: true });
    const keys = ['ELANOUS_STATE_DIR', 'ELANOUS_TRACK', 'ELANOUS_TRAIN_RUNNER', 'RESOURCE_FACTS_LEDGER', 'RESOURCE_FACTS_POLICY'] as const;
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    try {
      process.env.ELANOUS_STATE_DIR = join(root, 'state');
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'events.jsonl');
      process.env.RESOURCE_FACTS_POLICY = join(root, 'absent-policy.json');
      delete process.env.ELANOUS_TRACK;
      delete process.env.ELANOUS_TRAIN_RUNNER;
      recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian', actor: { id: 'host:msb1', kind: 'host', mode: 'owner', registered: true, host: 'msb1', owner: 'RES', meta: { roles: ['gate'], health: 'healthy', priority: 1, registryHealth: 'ready' } } }], process.env.RESOURCE_FACTS_LEDGER);
      resetResourceFactsCache();
      resetEffectiveInstanceRoot();
      const calls: string[] = [];
      const errors: string[] = [];
      const url = 'https://github.com/example/repo/pull/26022';
      const unrelatedUrl = 'https://github.com/example/repo/pull/26023';
      const prStore = join(root, 'pull-requests.json');
      writeFileSync(prStore, JSON.stringify({
        [url]: { base: 'main', labels: ['elanous:superseded', 'elanous:bench'], title: 'Bench arm' },
        [unrelatedUrl]: { base: 'release', labels: ['elanous:keep'], title: 'Unrelated change', files: ['src/other.ts'] },
      }));
      const readPrs = () => JSON.parse(readFileSync(prStore, 'utf8')) as Record<string, { base: string; labels: string[]; title: string; files?: string[] }>;
      const deps: PrLandDeps = {
        prodFreezeRoot: root,
        currentBranch: () => 'feat/guard',
        resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
        run: (command, args) => {
          if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
          if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : args[2] === 'origin/main' ? 'b'.repeat(40) : root };
          if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: 'src/cli/x.ts\n' };
          if (command === 'gh' && args[0] === 'pr' && args[1] === 'view') {
            const pr = readPrs()[args[2] ?? ''];
            if (!pr) return { ok: false, out: '', err: 'PR not found' };
            if (args.includes('baseRefName')) return { ok: true, out: `${pr.base}\n` };
            if (args.includes('labels')) return { ok: true, out: `${pr.labels.join('\n')}\n` };
          }
          return { ok: true, out: '' };
        },
        listUnfinishedRuns: () => [],
        queryRunningRuns: () => { throw new Error('observation unavailable'); },
        runTypecheckGate: () => true, runIsolationGate: () => true,
        runMockModuleRestoreGate: () => true, runModelHardcodeGate: () => true,
        runDaemonPortGate: () => true, runPublicLeakGate: () => 0,
        runExportLeakCheck: () => ({ measured: true, hits: [] }),
        runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
        runTestInterferenceGate: async () => 0, runLandGlobalChecks: () => true,
        runAndroidGate: () => true, runPwaGate: () => true, runIosGate: () => true,
        listOpenPrs: () => [],
        out: { log: () => {}, error: (line) => errors.push(line) },
        manager: {
          findPrForBranchOutcome: () => ({ status: 'ok OUTPUT', url }),
          upsertPr: (input: { base?: string; title?: string }) => {
            calls.push('upsert');
            const prs = readPrs();
            const pr = prs[url]!;
            if (input.base) pr.base = input.base;
            if (input.title) pr.title = input.title;
            writeFileSync(prStore, JSON.stringify(prs));
            return { ok: true, url, reused: true };
          },
          mergePrOutcome: () => { calls.push('merge'); return { ok: true, kind: 'merged' }; },
        } as unknown as PrLandDeps['manager'],
      };
      const code = await runPrLand({ cwd: root, body: 'Human-requested atomic PR landing.' }, deps);
      assert.equal(code, 1, 'bench PR must be refused');
      assert.equal(errors.some((line) => line.startsWith('✗ bench-guard: #26022')), true, 'refusal must be the bench guard');
      assert.deepEqual(calls, [], 'reused PR must not be changed or merged');
      assert.deepEqual(readPrs()[unrelatedUrl], { base: 'release', labels: ['elanous:keep'], title: 'Unrelated change', files: ['src/other.ts'] }, 'unrelated PR changes remain intact');
      ctx.recorder.event('bench-refused', { code, calls });
      return { ok: true };
    } finally {
      for (const key of keys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      resetResourceFactsCache();
      resetEffectiveInstanceRoot();
    }
  },
}];
