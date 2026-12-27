import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { createLiveElsWorkerReporter } from '../../../els/worker-ledger-live.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { runBodyCaptains } from '../../../kit/immune/body-captains.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

// Include both values in the first line: SimKit only surfaces the first line of a failure.
const equal = (actual: unknown, expected: unknown, what: string) =>
  assert.equal(actual, expected, `${what}: expected ${inspect(expected)}, observed ${inspect(actual)}`);
const deepEqual = (actual: unknown, expected: unknown, what: string) =>
  assert.deepEqual(actual, expected, `${what}: expected ${inspect(expected, { breakLength: Infinity })}, observed ${inspect(actual, { breakLength: Infinity })}`);

function exerciseFleet(root: string) {
  const id = 'FU-RECOVERY-8AD4C08CF80B9FEE9159-1249';
  const dir = join(root, 'fleet-test', 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T00:00:00Z');
  const goal: GoalRow = { id, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0', title: id,
    done: '', route: 'goal', why: '', status: 'autopsy', attempts: 1, at: '2026-12-22T00:00:00Z',
    triedHosts: [], goal: `Repair ${id}`, host: 'first-host', batch: 'first-capsule', summary: 'git worktree add failed — error: cannot update ref' };
  const first = { id: 'first-capsule', host: 'first-host', goals: [id], at: '2026-12-22T00:00:00Z', state: 'harvested', executionPath: 'capsule' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { [first.id]: first }, pregates: {} }));
  const launched: Array<{ host: string; batch: string; ids: string[] }> = [];
  const reads: string[] = [];
  const pr = 50123;
  const head = 'a'.repeat(40);
  const ports = {
    // The failure inbox is outside the conductor; supply the reported failure, not a pre-decided placement.
    failureFacts: () => new Map([['8AD4C08CF80B9FEE9159-1249', { status: 'open', line: 'git worktree add failed', evidence: 'error: cannot update ref', ref: 'git worktree add' }]]),
    hosts: () => ['first-host', 'second-host'],
    batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
    accountPin: () => ({ account: null, why: 'test' }),
    launch: (host: string, batch: string, goals: readonly { id: string }[]) => {
      launched.push({ host, batch, ids: goals.map(g => g.id) }); return { ok: true, detail: 'launched' };
    },
    readBatch: (_host: string, batch: string) => {
      reads.push(batch);
      return JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done',
        summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }] });
    },
    prView: (n: number) => n === pr ? { state: 'OPEN', isDraft: true, head, branch: 'fleet/sc-964', title: id, labels: [], base: 'main' } : null,
  } as unknown as ConductorPorts;
  const d = { dir, now, runId: 'sc-964', policy: loadFleetConductorPolicy(), ports };
  nodeAutopsy(d);
  equal(readLedger(d).goals[id]?.status, 'verified', 'failed capsule eligible for replacement');
  equal(nodePlace(d).outcome, 'placed', 'replacement placement outcome');
  deepEqual(launched.map(x => [x.host, x.ids]), [['second-host', [id]]], 'replacement host and exact goal');
  const batch = launched[0]!.batch;
  nodeHarvest({ ...d, now: new Date(+now + 60_000) });
  deepEqual(reads, [batch], 'harvest real batch read');
  equal(readLedger(d).goals[id]?.pr, pr, 'harvested open PR number');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-8AD4C08CF80B9FEE9159-1249',
  title: 'Operator closure does not report a hand-tab crash',
  async run({ universeRoot, recorder }) {
    // Registry event time is independent of the patrol clock: a delayed old row can arrive after a patrol.
    let registryTime = Date.now();
    const store = new WorkerRegistryStore(join(universeRoot, 'workers.sqlite'), () => new Date(registryTime));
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
        equal(core.newPane({ ws: 'TC', title: 'RELEASE', cwd: universeRoot, command: ['eln'] }).exitCode, 0, 'open hand tab exit code');
        return journal.panes[0]!;
      };
      const patrol = (now = new Date(registryTime)) => {
        const census = buildWorkerCensus({ hands: [], discovery: null, registry: store.listWorkers(),
          policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now: +now, sourceErrors: [] });
        return runBodyCaptains({ stateRoot: universeRoot, now, census }).find(r => r.kind === 'hand-tab')!;
      };
      const tab = open();
      equal(core.closeTab(tab.tabId).exitCode, 0, 'close hand tab exit code');
      // A delayed worker record has an event time before the previous successful patrol.
      const previousPatrol = new Date(registryTime + 2_000);
      const closed = patrol(previousPatrol);
      equal(closed.observed, 1, 'closed hand tab census count');
      deepEqual(failures(universeRoot).map(f => f.line), [], 'intentional close incidents');
      equal(store.getWorker('worker-' + tab.id)?.actualState, 'done', 'intentional tab closure state');
      equal(core.close(open().id).exitCode, 0, 'close pane exit code');
      open();
      equal(core.closeWorkspace('TC').exitCode, 0, 'close workspace exit code');
      deepEqual(store.listWorkers().map(w => w.actualState), ['done', 'done', 'done'], 'intentional closure states');

      const broken = open();
      crash();
      equal(core.closeTab(broken.tabId).exitCode, 0, 'close historical failed tab exit code');
      equal(store.getWorker('worker-' + broken.id)?.actualState, 'failed', 'historical failed tab state');
      const afterCrash = patrol(previousPatrol);
      equal(afterCrash.observed, 4, 'historical hand tab census count');
      equal(afterCrash.failures.length, 0, 'historical crash handoffs');
      deepEqual(failures(universeRoot).map(f => f.line), [], 'historical crash incidents');
      // A fresh failure after that patrol still follows the original #50177 handoff contract.
      registryTime = +previousPatrol + 1_000;
      const fresh = open();
      crash();
      equal(core.closeTab(fresh.tabId).exitCode, 0, 'close newly failed tab exit code');
      equal(store.getWorker('worker-' + fresh.id)?.actualState, 'failed', 'newly failed tab state');
      equal(patrol().failures.length, 1, 'new crash handoffs');
      patrol();
      deepEqual(failures(universeRoot).map(f => [f.line, f.by, f.ref, f.count]),
        [['Body hand-tab: failed', 'RUN-DOCTOR', 'worker:worker-' + fresh.id, 1]], 'new crash incident');
      exerciseFleet(universeRoot);
      recorder.event('hand-tab-recovery', {
        closed: closed.failures.length,
        brokenState: store.getWorker('worker-' + broken.id)?.actualState,
        crashes: failures(universeRoot).length,
      });
      return { ok: true };
    } finally { store.close(); }
  },
}];
