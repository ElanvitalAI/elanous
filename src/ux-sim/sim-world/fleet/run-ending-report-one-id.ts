// Proof: the batch and run persist reports, HQ fetches and merges them once, and acknowledges only after durable persistence.
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { nodePull, readCheckpointState } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveFetchCheckpoints } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { mergeEndingReports, type EndingReportRow } from '../../../kit/fleet-conductor/ending-reports.js';
import { rig } from './spot-edge-conductor.js';
import { loadSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { acknowledgeRunReports, publishRunReport } from '../../../worker/run-report-outbox.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadRunLedger } from '../../../self-implement/run-ledger.js';
import { acceptBatchDispatch, batchDispatchEnv, withRemoteBatchRunRecord } from '../../../worker/fleet-batch-run-record.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchRemoteDispatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { RUN_REPORT_ID_ENV, RUN_REPORT_ROOT_ENV, runReportOutbox, type RunReport } from '../../../worker/run-report-outbox.js';

export function runEndingChildEnv(root: string, parent: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...parent, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-ENDING-REPORT-ONE-ID',
  title: 'Run and runner endings reach HQ, merge once, and acknowledge after persistence',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'attempt-records');
    const worker: string[] = [];
    const remote: BatchRemoteDispatch = {
      leaseMs: 1,
      async ready() { return true; },
      async run(host, goal, _signal, _renew, _onActivity, lease) {
        if (!lease) throw new Error('missing attempt lease');
        acceptBatchDispatch({ hqIdentity: 'unknown' }, { env: {
          [batchDispatchEnv.dispatched]: '1', [batchDispatchEnv.run]: 'batch-scene', [batchDispatchEnv.lease]: lease,
        }, executionHost: host, goalIds: [goal.id!], ledgerDir: root });
        worker.push(lease);
        return host === 'worker-a' ? { state: 'lost', detail: 'connection closed' } : {
          state: 'finished', envelope: { id: goal.id!, goal: goal.goal, lane: '', workerId: 'capsule', state: 'done', summary: 'Completed', left: [] },
        };
      },
    };
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn() { throw new Error('unexpected local spawn'); },
      async collect() { throw new Error('unexpected local collect'); },
      async stop() { throw new Error('unexpected local stop'); },
    };
    const result = await runFleetBatch({ goals: [{ goal: 'One goal' }], kind: 'child-harness', fleet,
      remote: withRemoteBatchRunRecord(remote, { runId: 'batch-scene', originHost: 'hq', ledgerDir: root }),
      host: { hostname: 'hq', totalRamMb: 4096, freeRamMb: 0, cpus: 4, load1: 4 }, hqHost: 'hq', hqIdentity: 'hq',
      byHost: { 'worker-a': { idle: 3, working: 0 }, 'worker-b': { idle: 2, working: 0 } },
      eligibleRemoteHosts: ['worker-a', 'worker-b'], policy: loadFleetBatchPolicy(), sleep: async () => {} });
    const rows = loadRunLedger('batch-scene', root) ?? [];
    const hq = rows.filter(r => r.event === 'remote-batch-run');
    const onWorker = rows.filter(r => r.event === 'dispatched-batch-run');
    if (result.envelopes.length !== 1 || result.envelopes[0]!.state !== 'done' || hq.length !== 2 || onWorker.length !== 2 || worker.length !== 2)
      return simWorldFailure('attempt recording did not cover both dispatches');
    if (hq[0]!.data.lease !== worker[0] || onWorker[0]!.data.lease !== worker[0] || hq[1]!.data.lease !== worker[1] || onWorker[1]!.data.lease !== worker[1] || worker[0] === worker[1])
      return simWorldFailure('worker and HQ attempt leases differ');
    ctx.recorder.event('shared-attempt-lease', { attempts: 2, retries: 1 });

    // A real batch drives a real SI graph in a child process; only its work steps and the OS fleet boundary are fake.
    const server = join(ctx.universeRoot, 'server');
    mkdirSync(server, { recursive: true });
    let childExit: Promise<number> | null = null;
    let collected = 0;
    const childFleet: RunFleetBatchInput['fleet'] = {
      async spawn(request) {
        const id = request.params?.endingReportId;
        if (typeof id !== 'string') throw new Error('missing child ending id');
        const child = Bun.spawn([process.execPath, fileURLToPath(new URL('./fixtures/run-ending-body.ts', import.meta.url))], {
          env: { ...runEndingChildEnv(server), [RUN_REPORT_ID_ENV]: id, [RUN_REPORT_ROOT_ENV]: server },
          stdout: 'ignore', stderr: 'ignore',
        });
        childExit = child.exited;
        return { ok: true, workerId: 'real-graph', driver: 'child-harness', selection: null };
      },
      async collect(id) {
        if (++collected === 1) return { workerId: id, state: 'working', final: false, result: null, cleanup: null, tail: null };
        const code = await childExit!;
        return { workerId: id, state: code === 0 ? 'done' : 'failed', final: true,
          result: { ok: code === 0, summary: code === 0 ? 'graph completed' : 'graph failed' },
          cleanup: { salvaged: [], removed: [], left: [] }, tail: null };
      },
      async stop() { return { ok: false, refused: 'unexpected stop' }; },
      bodyFolder: id => id === 'real-graph' ? join(server, 'pads', 'folder-of-one') : null,
    };
    const local = await runFleetBatch({ goals: [{ id: 'one', goal: 'one goal' }], kind: 'child-harness', fleet: childFleet,
      params: { workdir: { stateRoot: server } }, owner: 'sim',
      host: { hostname: 'sim', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 },
      policy: loadFleetBatchPolicy(), sleep: async () => {} });
    if (local.envelopes.length !== 1 || local.envelopes[0]!.state !== 'done') return simWorldFailure('real run did not complete');
    const dir = runReportOutbox(server);
    const reports = readdirSync(dir).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')) as RunReport);
    const run = reports.filter(row => row.source === 'run'), batch = reports.filter(row => row.source === 'batch');
    if (batch.map(row => row.phase).sort().join(',') !== 'end,progress,start') return simWorldFailure('batch start progress and ending were not all retained');
    if (run.filter(row => row.phase === 'start').length !== 1 || run.filter(row => row.phase === 'end' && row.status === 'done').length !== 1 || !run.some(row => row.phase === 'progress'))
      return simWorldFailure('run start progress and ending were not all retained');
    if (batch.find(row => row.phase === 'end')?.status !== 'done' || !reports.every(row => row.endingId === batch[0]!.endingId))
      return simWorldFailure('run and batch did not report under one ending id');
    if (reports.map(row => `${row.source} ${row.phase} ${row.folder ?? ''}`.trim()).filter(x => x.includes('folder')).join() !== 'batch start folder-of-one')
      return simWorldFailure('the start of the batch did not name the folder of its body, and only it');
    ctx.recorder.event('server-outbox', { runStart: 1, runEnd: 1, batchStart: 1, batchEnd: 1 });

    // Cut the actual batch process after its start. Its detached graph child still writes its own ending on the server.
    const cutServer = join(ctx.universeRoot, 'server-cut');
    mkdirSync(cutServer, { recursive: true });
    const parent = Bun.spawn([process.execPath, fileURLToPath(new URL('./fixtures/run-ending-batch.ts', import.meta.url))], {
      env: runEndingChildEnv(cutServer), stdout: 'ignore', stderr: 'ignore',
    });
    const cutRows = (): RunReport[] => {
      const path = runReportOutbox(cutServer);
      return existsSync(path) ? readdirSync(path).filter(name => name.endsWith('.json')).map(name => JSON.parse(readFileSync(join(path, name), 'utf8')) as RunReport) : [];
    };
    try {
      const startDeadline = Date.now() + 20_000;
      while (!cutRows().some(row => row.source === 'batch' && row.phase === 'start') && Date.now() < startDeadline) await Bun.sleep(20);
      if (!cutRows().some(row => row.source === 'batch' && row.phase === 'start')) return simWorldFailure('batch start was not observed before the cut');
      parent.kill('SIGKILL');
      if (await parent.exited === 0) return simWorldFailure('batch did not die at the cut');
      const endDeadline = Date.now() + 20_000;
      while (!cutRows().some(row => row.source === 'run' && row.phase === 'end') && Date.now() < endDeadline) await Bun.sleep(20);
      const cut = cutRows(), ended = cut.filter(row => row.source === 'run' && row.phase === 'end');
      if (ended.length !== 1 || ended[0]!.status !== 'done' || cut.some(row => row.source === 'batch' && row.phase === 'end'))
        return simWorldFailure('run ending did not survive the batch process cut');
      if (!cut.every(row => row.endingId === ended[0]!.endingId)) return simWorldFailure('cut run changed ending id');
      ctx.recorder.event('batch-cut', { runEnd: 1, batchEnd: 0 });
    } finally { if (parent.exitCode === null) parent.kill('SIGKILL'); }
    // The same Git fetch used by HQ reads the retained server events; repeats must merge once.
    const repo = join(ctx.universeRoot, 'server-repo');
    execFileSync('git', ['init', '-q', repo]);
    const all = [...reports, ...cutRows()];
    for (const report of all) publishRunReport(repo, report);
    const policy = loadSpotCheckpointPolicy(join(process.cwd(), 'graphs/policies/spot-checkpoint.yaml'));
    const fetch = () => liveFetchCheckpoints('sim', { policy, storeAbs: join(ctx.universeRoot, 'hq-store'), objectsFromAbs: repo, remoteRepo: repo, url: () => repo });
    const first = fetch();
    if (!first.ok) return simWorldFailure(`report pull failed: ${first.detail}`);
    if (!first.reports?.some(row => row.phase === 'start' && row.endingId === batch[0]!.endingId && row.folder === 'folder-of-one')) return simWorldFailure('the name of the folder did not reach HQ');
    const endingRows: EndingReportRow[] = [];
    mergeEndingReports(endingRows, first.reports ?? []);
    const second = fetch();
    if (!second.ok) return simWorldFailure(`second report pull failed: ${second.detail}`);
    mergeEndingReports(endingRows, second.reports ?? []);
    const normal = endingRows.find(row => row.endingId === batch[0]!.endingId);
    if (!normal || normal.seenBy.slice().sort().join(',') !== 'hq,run,runner' || normal.events.length !== 2)
      return simWorldFailure('HQ did not merge the run and batch endings exactly once');
    const cutEnd = cutRows().find(row => row.source === 'run' && row.phase === 'end')!;
    if (!endingRows.some(row => row.endingId === cutEnd.endingId && row.seenBy.includes('run')))
      return simWorldFailure('HQ did not find the run ending after the batch died');
    if (local.envelopes[0]!.answeredBy !== undefined)
      return simWorldFailure('single-goal batch started a brain call for reporting');

    // End-to-end nodePull: HQ persists endings and endingAcks before acknowledging, retries when ack fails,
    // removes only accepted ending reports once ack succeeds, and keeps untaken reports on the server.
    const hqDir = join(ctx.universeRoot, 'hq-conductor');
    const hqStore = join(ctx.universeRoot, 'hq-node-store');
    let ackAvailable = false;
    let ackAttempts = 0;
    const attempts = (): number => ackAttempts;
    const nodeRig = rig(hqDir, 'one', () => false, {
      fetchCheckpoints: () => liveFetchCheckpoints('sim-server', { policy, storeAbs: hqStore, objectsFromAbs: repo, remoteRepo: repo, url: () => repo }),
      acknowledgeEndingReports: (_host, pending) => {
        ackAttempts++;
        const persisted = readCheckpointState(nodeRig.d(new Date('2026-12-27T00:00:00Z')));
        if (!persisted.endings?.some(row => row.endingId === normal.endingId))
          throw new Error('ending was not persisted before acknowledgement');
        if (!ackAvailable) return false;
        acknowledgeRunReports(server, pending);
        acknowledgeRunReports(cutServer, pending);
        return true;
      },
    }, policy);
    const ledger = JSON.parse(readFileSync(join(nodeRig.dir, 'ledger.json'), 'utf8'));
    ledger.batches['batch-sim'] = { id: 'batch-sim', host: 'sim-server', state: 'placed', ship: true, goals: ['one'], at: '2026-12-27T00:00:00Z' };
    ledger.goals.one = { ...ledger.goals.one, status: 'placed', host: 'sim-server', batch: 'batch-sim' };
    writeFileSync(join(nodeRig.dir, 'ledger.json'), JSON.stringify(ledger));

    // First pull: ack transport is unavailable — reports must stay in the server outbox.
    nodePull(nodeRig.d(new Date('2026-12-27T00:00:00Z')));
    if (attempts() !== 1) return simWorldFailure('nodePull did not attempt acknowledgement on first pull');
    if (!reports.every(row => existsSync(join(runReportOutbox(server), `${row.eventId}.json`))))
      return simWorldFailure('server outbox lost reports when HQ acknowledgement failed');

    // Second pull: ack transport succeeds — accepted ending reports are removed, untaken stay, and endings are counted once.
    ackAvailable = true;
    nodePull(nodeRig.d(new Date('2026-12-27T00:05:00Z')));
    if (attempts() !== 2) return simWorldFailure('nodePull did not retry acknowledgement on second pull');
    const acceptedNormal = reports.filter(row => row.phase === 'end');
    if (acceptedNormal.some(row => existsSync(join(runReportOutbox(server), `${row.eventId}.json`))))
      return simWorldFailure('accepted ending reports stayed in the server outbox');
    if (!reports.filter(row => row.phase !== 'end').every(row => existsSync(join(runReportOutbox(server), `${row.eventId}.json`))))
      return simWorldFailure('untaken report was removed');
    if (existsSync(join(runReportOutbox(cutServer), `${cutEnd.eventId}.json`)))
      return simWorldFailure('cut run ending stayed in the server outbox after acknowledgement');
    const finalState = readCheckpointState(nodeRig.d(new Date('2026-12-27T00:05:00Z')));
    const finalNormal = finalState.endings?.find(row => row.endingId === normal.endingId);
    if (!finalNormal || finalNormal.events.length !== 2 || finalNormal.seenBy.slice().sort().join(',') !== 'hq,run,runner')
      return simWorldFailure('repeated pull did not keep one ending row with three witnesses');
    ctx.recorder.event('hq-ack-retry', { ackAttempts, mergedEndings: finalState.endings?.length ?? 0 });
    return { ok: true };
  },
}];
