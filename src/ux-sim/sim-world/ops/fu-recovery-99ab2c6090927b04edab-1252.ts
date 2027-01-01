import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { createLiveElsWorkerReporter } from '../../../els/worker-ledger-live.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { bodyCaptainsPath, runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

// HQ worker-p9609e32a changed working -> failed at 22:09:17.164Z.
// The RECOVERY close-tab audit confirmed the same pane at 22:09:17.165Z.
export function exerciseTabClose(root: string, tabTitle = 'RECOVERY') {
  const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
  try {
    let journal = emptyJournal();
    let exit = () => {};
    let killed = 0;
    const core = createElsCore({
      load: () => journal, save: next => { journal = next; },
      workerReporter: createLiveElsWorkerReporter(store, {
        journalPaneIds: () => new Set(journal.panes.map(p => p.id)),
      }),
      spawn: () => {
        let alive = true;
        return {
          id: 'pty-recovery', isAlive: () => alive, write: () => {}, renderScreen: async () => '',
          onExit: cb => { exit = () => { alive = false; cb(); }; },
          exitInfo: () => ({ code: 17, reason: 'process exited' }),
          kill: () => { killed++; exit(); },
        };
      },
    });
    core.start();
    const open = (command: readonly string[] = ['sh']) => {
      const result = core.newPane({ ws: 'TC', title: tabTitle, cwd: root, command });
      assert.equal(result.exitCode, 0);
      const pane = journal.panes.find(p => p.id === JSON.parse(result.message).pane)!;
      assert.equal(store.getWorker('worker-' + pane.id)?.actualState, 'working');
      return pane;
    };
    const patrol = () => {
      const now = new Date();
      const census = buildWorkerCensus({ hands: [], discovery: null, registry: store.listWorkers(),
        policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: +now });
      return {
        census,
        row: runBodyCaptains({ stateRoot: root, now, census }).find(r => r.kind === 'hand-tab')!,
      };
    };
    const live = open();
    assert.equal(core.closeTab(live.tabId).exitCode, 0);
    assert.equal(killed, 1);
    const livePatrol = patrol();
    assert.equal(livePatrol.row.observed, 1);
    assert.deepEqual(failures(root).map(f => f.line), []);
    assert.equal(store.getWorker('worker-' + live.id)?.actualState, 'done');
    assert.deepEqual(livePatrol.census.profiles.filter(p => p.state === 'failed'), []);

    const crashed = open();
    exit();
    assert.equal(core.closeTab(crashed.tabId).exitCode, 0);
    const crashedPatrol = patrol();
    assert.equal(crashedPatrol.row.observed, 2);
    // Since BODY-CAPTAIN-CRASHED-HAND-ONCE (#51090), a newly crashed hand tab (code 17 exit) is
    // reported once to RUN-DOCTOR via failure-inbox.jsonl; the intentional close above stays silent.
    const inbox = failures(root);
    assert.deepEqual(inbox.map(f => [f.line, f.by, f.ref]),
      [['Body hand-tab: failed', 'RUN-DOCTOR', 'worker:worker-' + crashed.id]]);
    assert.deepEqual(crashedPatrol.row.failures, [inbox[0]!.id]);
    const captainSnapshot = JSON.parse(readFileSync(bodyCaptainsPath(root), 'utf8')).find((r: { kind: string }) => r.kind === 'hand-tab');
    assert.deepEqual(captainSnapshot, crashedPatrol.row);
    // A second patrol does not report the same crash again.
    assert.deepEqual(patrol().row.failures, []);
    assert.equal(failures(root).length, 1);
    const failedAfterCrash = crashedPatrol.census.profiles.filter(p => p.state === 'failed');
    assert.deepEqual(failedAfterCrash.map(p => p.id), ['worker-' + crashed.id]);
    assert.equal(store.getWorker('worker-' + crashed.id)?.actualState, 'failed');

    // DIRECTOR 12-22 17:53: closing a live pod tab cancels that worker — it stays failed, never done.
    const pod = open(['kubectl', 'logs', '-f', 'pod/demo']);
    assert.equal(pod.place?.runtime, 'pod');
    assert.equal(core.closeTab(pod.tabId).exitCode, 0);
    assert.equal(store.getWorker('worker-' + pod.id)?.actualState, 'failed', 'a closed pod tab was recorded as done');
    return { closed: livePatrol.row.failures.length, crashed: failedAfterCrash.length };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-99AB2C6090927B04EDAB-1252',
  title: 'Closing a live seat tab does not report a worker crash',
  async run(ctx) {
    ctx.recorder.event('hand-tab-incidents', exerciseTabClose(ctx.universeRoot));
    return { ok: true };
  },
}];
