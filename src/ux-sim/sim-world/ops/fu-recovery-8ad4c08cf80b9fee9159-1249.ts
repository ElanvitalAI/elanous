import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { createLiveElsWorkerReporter } from '../../../els/worker-ledger-live.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-8AD4C08CF80B9FEE9159-1249',
  title: 'Operator closure does not report a hand-tab crash',
  async run({ universeRoot, recorder }) {
    const store = new WorkerRegistryStore(join(universeRoot, 'workers.sqlite'));
    try {
      let journal = emptyJournal();
      let crash: () => void = () => { throw Error('No PTY'); };
      const core = createElsCore({
        load: () => journal, save: next => { journal = next; },
        workerReporter: createLiveElsWorkerReporter(store, {
          journalPaneIds: () => new Set(journal.panes.map(p => p.id)),
        }),
        spawn: () => {
          let alive = true;
          let exit: () => void = () => {};
          const stop = () => { alive = false; exit(); };
          crash = stop;
          return { id: 'fake-pty', isAlive: () => alive, write() {}, renderScreen: async () => '',
            onExit(cb) { exit = cb; }, kill: stop, exitInfo: () => ({ code: 1, reason: 'process exited' }) };
        },
      });
      core.start();
      const open = () => {
        assert.equal(core.newPane({ ws: 'TC', title: 'RELEASE', cwd: universeRoot, command: ['eln'] }).exitCode, 0);
        return journal.panes[0]!;
      };
      const patrol = () => {
        const now = new Date();
        const census = buildWorkerCensus({ hands: [], discovery: null, registry: store.listWorkers(),
          policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: +now, sourceErrors: [] });
        return runBodyCaptains({ stateRoot: universeRoot, now, census }).find(r => r.kind === 'hand-tab')!;
      };
      const tab = open();
      assert.equal(core.closeTab(tab.tabId).exitCode, 0);
      const closed = patrol();
      assert.equal(closed.observed, 1);
      assert.deepEqual(failures(universeRoot).map(f => f.line), []);
      assert.equal(store.getWorker('worker-' + tab.id)?.actualState, 'done');
      assert.equal(core.close(open().id).exitCode, 0);
      open();
      assert.equal(core.closeWorkspace('TC').exitCode, 0);
      assert.deepEqual(store.listWorkers().map(w => w.actualState), ['done', 'done', 'done']);

      const broken = open();
      crash();
      assert.equal(core.closeTab(broken.tabId).exitCode, 0);
      assert.equal(store.getWorker('worker-' + broken.id)?.actualState, 'failed');
      const afterCrash = patrol();
      assert.equal(afterCrash.observed, 4);
      assert.equal(afterCrash.failures.length, 0);
      assert.deepEqual(failures(universeRoot).map(f => f.line), []);
      recorder.event('hand-tab-recovery', {
        closed: closed.failures.length,
        brokenState: store.getWorker('worker-' + broken.id)?.actualState,
        crashes: failures(universeRoot).length,
      });
      return { ok: true };
    } finally { store.close(); }
  },
}];
