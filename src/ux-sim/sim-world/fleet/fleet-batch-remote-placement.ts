import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { debug } from '../../../debug/log.js';
import { loadCapacityPolicy } from '../../../kit/resource-facts/capacity.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { loadRunLedger } from '../../../self-implement/run-ledger.js';
import { batchRemoteRoom, liveBatchRemote } from '../../../worker/fleet-batch-remote.js';
import { acceptBatchDispatch, withRemoteBatchRunRecord } from '../../../worker/fleet-batch-run-record.js';
import { goalIds, loadFleetBatchPolicy, runFleetBatch, type BatchFleet, type BatchGoal, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import { batchCensus, fleetIdentity } from '../../../worker/fleet-hq.js';
import type { SimWorldScenario } from '../types.js';

/** The `NAME=value` words the HQ script puts before `eln fleet batch` (the script travels as `bash -lc '<script>'`). */
function scriptEnv(command: string): Record<string, string> {
  const script = command.replace(/^bash -lc '/u, '').replace(/'$/u, '').replaceAll(`'\\''`, `'`);
  const line = script.split('\n').find((l) => l.includes(' eln fleet batch ')) ?? '';
  return Object.fromEntries([...line.split(' eln fleet batch ')[0]!.matchAll(/\b([A-Z][A-Z0-9_]*)=('[^']*'|\S+)/gu)]
    .map(([, name, value]) => [name!, value!.replace(/^'|'$/gu, '')]));
}

/** The ssh binary: reads the goal line, runs `worker` with the env the HQ script exports, prints the worker's receipt. */
function sshWorker(worker: (env: Record<string, string>, goal: BatchGoal) => Promise<string>) {
  return (argv: readonly string[]): ChildProcessWithoutNullStreams => {
    const out = new PassThrough();
    const err = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: out, stderr: err, kill: () => true }) as
      unknown as ChildProcessWithoutNullStreams;
    const close = (code: number, stdout: string, stderr = ''): void => {
      let open = 2;
      const ended = (): void => { if (--open === 0) child.emit('close', code, null); };
      out.once('end', ended);
      err.once('end', ended);
      out.end(stdout);
      err.end(stderr);
    };
    child.stdin.once('data', (line: Buffer) => {
      const [goal] = JSON.parse(line.toString().split('\n', 1)[0]!) as BatchGoal[];
      worker(scriptEnv(argv[argv.length - 1]!), goal!).then((receipt) => close(0, receipt), (error: unknown) => close(1, '', String(error)));
    });
    return child;
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-BATCH-REMOTE-PLACEMENT-PROOF',
  title: 'A CPU-full batch plans and launches on a healthy ledger hand host',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = new Date('2026-12-14T12:00:00Z');
    const ledgerPath = join(root, 'placement-world.jsonl');
    const starts = join(root, 'placement-starts.jsonl');
    const conductor = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(conductor, { recursive: true });
    writeFileSync(starts, '');
    recordWorldEvents([
      ['hand-east', 'hand', 8, 4, 32],
      ['hand-hot', 'hand', 12, 12, 32],
      ['hand-low-ram', 'hand', 8, 0, 4],
      ['gate-idle', 'gate', 12, 0, 32],
    ].map(([host, role, ncpu, load1, memAvailGb]) => ({
      event: 'world-actor', at: now.toISOString(), by: 'loop:guardian',
      actor: { id: 'host:' + host, kind: 'host', mode: 'owner', registered: true, host: String(host), owner: 'RES',
        meta: { roles: [role], health: 'healthy', ncpu, load1, memAvailGb, factsAt: now.toISOString() } },
    })), ledgerPath);
    const facts = resourceFacts({ ledgerPath, policyFile: join(root, 'placement-policy.json'), now });
    const policy = loadFleetBatchPolicy();
    const local: BatchFleet = {
      async spawn() { throw new Error('CPU-full coordinator spawned locally'); },
      async collect() { throw new Error('Unexpected local collect'); },
      async stop() { throw new Error('Unexpected local stop'); },
    };
    const goals = [{ id: 'alpha', goal: 'Build alpha' }, { id: 'beta', goal: 'Build beta' }];
    const input: RunFleetBatchInput = {
      goals, kind: 'child-harness', policy, fleet: local, hqHost: 'other-hq', hqIdentity: 'other',
      host: { hostname: 'coordinator', cpus: 8, load1: 8, totalRamMb: 32768, freeRamMb: 32768 },
      remoteRoom: batchRemoteRoom('coordinator', policy, { facts, stateRoot: root, now }),
      remote: {
        leaseMs: 1,
        async ready(host) { return host === 'hand-east'; },
        async run(host, goal) {
          const worker = await runFleetBatch({
            goals: [goal], policy, kind: 'child-harness',
            host: { hostname: host, cpus: 8, load1: 4, totalRamMb: 32768, freeRamMb: 32768 },
            fleet: {
              async spawn(request) {
                appendFileSync(starts, `${host}: ${request.goal}\n`);
                return { ok: true, workerId: 'remote-' + goal.id, driver: 'child-harness', selection: null };
              },
              async collect(workerId) {
                return { workerId, final: true, state: 'done', tail: null, cleanup: null,
                  result: { ok: true, summary: 'Completed at worker' } };
              },
              stop: local.stop,
            },
          });
          return { state: 'finished', envelope: worker.envelopes[0]! };
        },
      },
    };

    const planned = await runFleetBatch({ ...input, dryRun: true });
    const placement = planned.plan.placement;
    ctx.recorder.event('fleet.placement.plan', { localCpuSlots: planned.plan.slots.cpuSlots, placement, goals: planned.plan.goals });
    if (planned.plan.slots.cpuSlots !== 0 || placement.mode !== 'placed' || placement.host !== 'hand-east'
      || placement.slots !== 4 || planned.envelopes.map(e => e.id + ':' + e.state).join(',') !== 'alpha:placed,beta:placed'
      || readFileSync(starts, 'utf8') !== '') {
      return { ok: false, reason: 'U1: dry run must place both goals in four remote slots without starting them', diff: JSON.stringify(planned) };
    }

    const launched = await runFleetBatch(input);
    const startsText = readFileSync(starts, 'utf8');
    ctx.recorder.event('fleet.placement.launch', { starts: startsText, envelopes: launched.envelopes });
    if (startsText !== 'hand-east: Build alpha\nhand-east: Build beta\n'
      || launched.envelopes.map(e => e.workerId + ':' + e.state).join(',') !== 'remote-alpha:done,remote-beta:done') {
      return { ok: false, reason: 'C1: both capsules must start and complete on the selected worker', diff: JSON.stringify(launched) };
    }

    writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({
      hostHolds: { 'hand-east': { until: '2026-12-14T13:00:00Z', why: 'scene maintenance', at: now.toISOString() } },
    }));
    const waiting = await runFleetBatch({ ...input, dryRun: true,
      remoteRoom: batchRemoteRoom('coordinator', policy, { facts, stateRoot: root, now }) });
    const summary = waiting.summary;
    ctx.recorder.event('fleet.placement.wait', { summary });
    if (waiting.plan.placement.mode !== 'local' || !summary.includes('waiting for room: coordinator has 0 CPU slots')
      || !summary.includes('hand-east: quarantined (scene maintenance)')
      || !summary.includes(`hand-hot: load per core at or above ${loadCapacityPolicy().maxLoadPerCpu}`)
      || !summary.includes('hand-low-ram: no RAM slots') || readFileSync(starts, 'utf8') !== startsText) {
      return { ok: false, reason: 'E1/U1: quarantine, high load and low RAM must leave a wait reason and no remote placement', diff: JSON.stringify(waiting) };
    }
    return { ok: true };
  },
}, {
  // FLEET-BATCH-REMOTE-PLACEMENT r2 — #46644 refused a batch HQ had already verified and dispatched («HQ identity unknown» on
  // the worker). HQ (production SSH adapter · only the ssh binary is a stand-in) carries its run id and an attempt id; the
  // worker runs local under that run id. HQ stays protected even with a dispatch signal.
  id: 'FLEET-BATCH-DISPATCHED-WORKER-LOCAL',
  title: 'A worker HQ dispatched runs local under the HQ run id; ordinary workers run locally and HQ stays protected',
  async run(ctx) {
    const ledgerDir = join(ctx.universeRoot, `fleet-batch-dispatched-s${ctx.seed}`);
    mkdirSync(ledgerDir, { recursive: true });
    const policy = loadFleetBatchPolicy();
    const ips: Readonly<Record<string, string>> = { 'worker-a': '192.0.2.21', 'worker-b': '192.0.2.22' };
    const unverified = fleetIdentity('worker-a', '', ['hq-alias'], (host) => ips[host] ?? null);
    const sameMachine = fleetIdentity('worker-a', '', ['hq-alias'], (host) => host === 'hq-alias' ? ips['worker-a']! : ips[host] ?? null);
    const lines: Record<string, unknown>[] = [];
    const unregister = debug.registerSink({ name: 'fleet-batch-dispatched-scene', emit: (entry) => {
      if (entry.category === 'fleet-batch' && String(entry.event).startsWith('dispatch-')) lines.push({ event: entry.event, ...entry.data as object });
    } });
    const spawned: string[] = [];
    const worker = (identity: typeof unverified) => async (env: Record<string, string>, goal: BatchGoal): Promise<string> => {
      const accepted = acceptBatchDispatch(identity, { env, executionHost: 'worker-a', goalIds: goalIds([goal]), ledgerDir });
      const byHost = await batchCensus(accepted.identity, async () => ({ 'worker-b': { idle: 2, working: 0 } }));
      const result = await runFleetBatch({
        goals: [goal], kind: 'child-harness', policy, byHost, hqHost: accepted.identity.hqHost, hqIdentity: accepted.identity.hqIdentity,
        host: { hostname: 'worker-a', cpus: 8, load1: 0, totalRamMb: 32768, freeRamMb: 32768 }, sleep: async () => {},
        fleet: {
          async spawn(request) { spawned.push(`worker-a: ${request.goal}`); return { ok: true, workerId: 'local-1', driver: 'child-harness', selection: null }; },
          async collect(workerId) { return { workerId, final: true, state: 'done', tail: null, cleanup: null, result: { ok: true, summary: 'Completed at worker' } }; },
          async stop() { return { ok: true, detail: 'stopped' }; },
        },
      });
      return JSON.stringify({ envelopes: result.envelopes });
    };
    const hq = (identity: typeof unverified, runId?: string) => withRemoteBatchRunRecord(
      liveBatchRemote('https://example.invalid/fleet/repo.git', policy.goalTimeoutMin * 60_000, { exec: sshWorker(worker(identity)) }, runId ? { runId } : {}),
      { runId: runId ?? `batch-${ctx.seed}-unrecorded`, originHost: 'hq-alias', ledgerDir });
    const rowsOf = (runId: string) => (loadRunLedger(runId, ledgerDir) ?? []).map((row) => [row.event, row.data.runId, row.data.executionHost]);
    const envelopeOf = (answer: Awaited<ReturnType<ReturnType<typeof hq>['run']>>) =>
      answer.state === 'finished' ? [answer.envelope.state, answer.envelope.summary] : ['lost', answer.detail];
    try {
      if (unverified.hqIdentity !== 'unknown' || sameMachine.hqIdentity !== 'hq') {
        return { ok: false, reason: 'fixture: identities must read unknown and hq', diff: JSON.stringify([unverified.hqIdentity, sameMachine.hqIdentity]) };
      }
      const runA = `batch-${ctx.seed}-a`;
      const runC = `batch-${ctx.seed}-c`;
      // (a) signal ⊕ run id · worker identity unknown → local, one dispatched-batch-run row under HQ's run id.
      const a = await hq(unverified, runA).run('worker-a', { id: 'alpha', goal: 'Build alpha' });
      const attemptA = lines.find((l) => l.event === 'dispatch-attempt' && l.runId === runA);
      const rowA = (loadRunLedger(runA, ledgerDir) ?? []).find((row) => row.event === 'dispatched-batch-run');
      // (b) no signal · identity unknown → local (an operator-run batch on the worker).
      const b = JSON.parse(await worker(unverified)({}, { id: 'beta', goal: 'Build beta' })) as { envelopes: { state: string; summary: string }[] };
      // (c) signal ⊕ run id · worker identity hq → the signal is ignored · the HQ rule places on the census host.
      const c = await hq(sameMachine, runC).run('worker-a', { id: 'gamma', goal: 'Build gamma' });
      // (d) signal without a run id · identity unknown → local.
      const d = await hq(unverified).run('worker-a', { id: 'delta', goal: 'Build delta' });
      const decisions = lines.filter((l) => l.event === 'dispatch-signal').map((l) => [l.decision, l.runId, l.hqIdentity]);
      const observed = {
        a: envelopeOf(a), b: [b.envelopes[0]?.state, b.envelopes[0]?.summary], c: envelopeOf(c), d: envelopeOf(d), spawned, decisions,
        rowsA: rowsOf(runA), rowsC: rowsOf(runC),
        rowA: rowA && { goalIds: rowA.data.goalIds, path: rowA.data.path, leaseIsAttempt: !!attemptA?.lease && rowA.data.lease === attemptA.lease },
      };
      ctx.recorder.event('fleet.dispatched-worker', observed);
      const expected = {
        a: ['done', 'Completed at worker'], b: ['done', 'Completed at worker'], c: ['placed', 'worker-a is the HQ host — placed on worker-b (census idle 2 · working 0)'],
        d: ['done', 'Completed at worker'], spawned: ['worker-a: Build alpha', 'worker-a: Build beta', 'worker-a: Build delta'],
        decisions: [['honored', runA, 'unknown'], ['absent', null, 'unknown'], ['ignored-hq', runC, 'hq'], ['ignored-no-run', null, 'unknown']],
        rowsA: [['dispatched-batch-run', runA, 'worker-a'], ['remote-batch-run', runA, 'worker-a']],
        rowsC: [['remote-batch-run', runC, 'worker-a']],
        rowA: { goalIds: ['alpha'], path: 'fleet-batch', leaseIsAttempt: true },
      };
      for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
        if (JSON.stringify(observed[key]) !== JSON.stringify(expected[key])) {
          return { ok: false, reason: `row ${key}: dispatched-worker placement, record or observation line differs`, diff: JSON.stringify({ expected: expected[key], observed: observed[key] }) };
        }
      }
      return { ok: true };
    } finally { unregister(); }
  },
}];
