import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { resetEffectiveInstanceRoot } from '../../../instance/resolve.js';
import { INFLIGHT_REGISTRY_FILE, listInflight, registerInflight } from '../../../pr-tool/inflight-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-40136E59A3430C9E4FE5-REST-OPEN',
  title: 'A cleanup failure cannot undo a confirmed landing',
  async run(ctx) {
    const previous = { state: process.env.ELANOUS_STATE_DIR, track: process.env.ELANOUS_TRACK, train: process.env.ELANOUS_TRAIN_RUNNER };
    const root = join(ctx.universeRoot, 'inflight-landing');
    mkdirSync(root, { recursive: true });
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_TRACK = 'inflight-sim';
    process.env.ELANOUS_TRAIN_RUNNER = '1';
    resetEffectiveInstanceRoot();
    try {
      const taskStatePath = join(root, 'task-agent-actions.json');
      const registry = join(root, INFLIGHT_REGISTRY_FILE);
      const calls: Array<{ number: number; cwd: string }> = [];
      const fragments: number[] = [];
      let merged = true;
      let files = ['src/cli/x.ts'];
      const fixture = () => {
        writeFileSync(taskStatePath, JSON.stringify({ tasks: {
          landed: { id: 'landed', text: 't', createdAt: '2026-10-17T00:00:00Z', status: 'launched', history: [], runId: 'run-landed', pr: { number: 27777 } },
          other: { id: 'other', text: 't', createdAt: '2026-10-17T00:00:00Z', status: 'launched', history: [], runId: 'run-other' },
        } }));
        registerInflight({ runId: 'run-landed', cell: 'CELL-L', intent: 'landed', files: ['src/cli/x.ts'], cardId: 'landed' }, { path: registry });
        registerInflight({ runId: 'run-other', cell: 'CELL-O', intent: 'other', files: ['src/cli/x.ts'], cardId: 'other' }, { path: registry });
      };
      const deps: PrLandDeps = {
        prodFreezeRoot: root, taskStatePath,
        currentBranch: () => 'feat/inflight',
        resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
        run: (command, args) => {
          if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
          if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : root };
          if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: `${files.join('\n')}\n` };
          if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: 'main\n' };
          return { ok: true, out: '' };
        },
        listUnfinishedRuns: () => [], queryRunningRuns: () => { throw new Error('observation unavailable'); },
        runTypecheckGate: () => true, runIsolationGate: () => true, runMockModuleRestoreGate: () => true,
        runModelHardcodeGate: () => true, runDaemonPortGate: () => true, runPublicLeakGate: () => 0,
        runExportLeakCheck: () => ({ measured: true, hits: [] }), runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
        runTestInterferenceGate: async () => 0, runLandGlobalChecks: () => true, runAndroidGate: () => true,
        runPwaGate: () => true, runIosGate: () => true, listOpenPrs: () => [], out: { log: () => {}, error: () => {} },
        onMergedSupersede: async (number, cwd) => { calls.push({ number, cwd }); throw new Error('GitHub comment unavailable'); },
        onMergedConductorCellFragments: async number => { fragments.push(number); return 'https://github.com/example/repo/pull/99'; },
        manager: {
          findPrForBranchOutcome: () => ({ status: 'NOT_FOUND' }),
          upsertPr: () => ({ ok: true, url: 'https://github.com/example/repo/pull/27777', reused: true }),
          mergePrOutcome: () => merged ? { ok: true, kind: 'merged' } : { ok: false, kind: 'not-merged', state: 'CLOSED' },
        } as unknown as PrLandDeps['manager'],
      };
      fixture();
      assert.equal(await runPrLand({ body: 'inflight landing test.' }, deps), 0);
      assert.deepEqual(calls, [{ number: 27777, cwd: process.cwd() }]);
      assert.deepEqual(listInflight({}, { path: registry }).map(entry => entry.runId), ['run-other']);
      calls.length = 0;
      fixture();
      merged = false;
      assert.equal(await runPrLand({ body: 'inflight landing test.' }, deps), 1);
      assert.deepEqual(calls, []);
      assert.deepEqual(listInflight({}, { path: registry }).map(entry => entry.runId).sort(), ['run-landed', 'run-other']);
      merged = true;
      files = ['docs/conductor/cells/release-loop.md'];
      assert.equal(await runPrLand({ body: 'inflight landing test.' }, deps), 0);
      assert.deepEqual(fragments, [27777]);
      fragments.length = 0;
      files = ['docs/conductor/cells/conductor.md', 'docs/conductor/CONDUCTOR.md'];
      assert.equal(await runPrLand({ body: 'inflight landing test.' }, deps), 0);
      assert.deepEqual(fragments, []);
      return { ok: true };
    } finally {
      if (previous.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous.state;
      if (previous.track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previous.track;
      if (previous.train === undefined) delete process.env.ELANOUS_TRAIN_RUNNER; else process.env.ELANOUS_TRAIN_RUNNER = previous.train;
      resetEffectiveInstanceRoot();
    }
  },
}];
