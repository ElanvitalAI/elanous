import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { invalidateOpsValues } from '../../../kit/ops-values/reader.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath, readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { machineLifecycle } from '../../../res-graphs/machine-lifecycle.js';
import { observeMachine, tailnet } from '../../../res-graphs/machine-live.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { emptyFleet, loadFleet, saveFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const repo = resolve(import.meta.dir, '../../../..');
import { machineSwitchesOn } from '../ops/machine-switches.js';
const file = 'graphs/triggers/guardian-machine-lifecycle.yaml';
const worker = { host: 'fixed-sim', paid: true, paidApproved: true, hq: false, roles: ['test'], health: 'healthy',
  priority: 1, ncpu: null, note: null, source: 'ledger', tags: ['cloud:aws', 'billing:ondemand'] } as const;

for (const [retain, yesTaken] of [[false, false], [true, false], [false, true]]) test('test universe · GUARDIAN tick → 96% fixed VM · '
  + (yesTaken ? 'the yes is taken back during the hand-over: the old one keeps its row, name and disk' : retain ? 'retained volume blocks launch' : 'golden replacement and retirement'), async () => {
  const stateRoot = mkdtempSync('/tmp/machine-tick-');
  const db = openTriggerRegistry(stateRoot);
  const now = new Date('2026-12-20T01:07:00Z');
  const worldLedgerPath = resourceLedgerPath(stateRoot);
  const w = spotWorld(stateRoot, { now, worldLedgerPath, placedBatches: () => ({}), stageSlots: () => ({ stages: {} }) });
  try {
    const d = w.deps();
    d.deskJobs = () => [];
    d.newWorkHold = () => null;
    const { host } = worker;
    expect(writeHost({ host, op: 'add', by: 'loop:guardian', kind: 'vm', health: 'ready', reason: 'Synthetic worker',
      addTags: [...worker.tags] }, { ledgerPath: worldLedgerPath, now }).result).toBe('applied');
    const measuredAt = now.toISOString();
    const event = { host, measuredAt, outcome: 'ready', diskPercent: 96 };
    mkdirSync(join(stateRoot, 'host-readiness'));
    writeFileSync(join(stateRoot, 'host-readiness/last.json'), JSON.stringify({ results: [event, event] }));
    const vars = { stateRoot, seatState: d.seatState };
    const hosts = () => [worker];
    const preview = await machineTrigger({ input: { vars } }, true, d, hosts);
    expect(preview.plan).toMatchObject([{ host, reason: 'disk' }]);
    expect(existsSync(join(stateRoot, 'machine-lifecycle'))).toBe(false);
    await machineSwitchesOn(stateRoot, now);
    const decl = readTriggerDecl(file, repo);
    expect(registerTrigger(db, decl, { now }).row).toMatchObject({ owner: 'GUARDIAN', supervisor: 'guardian', stage: 'live', cron: '*/5 * * * *' });
    expect((await setOpsValue({ key: 'machine-lifecycle.yaml#period_min', value: 7, by: 'GUARDIAN', why: 'test cadence' },
      { stateRoot, now })).ok).toBe(true);
    expect(listTriggers(db)[0]?.cron).toBe('*/7 * * * *');
    const actions: string[] = [];
    // #50226: a verified 200 GB root and a growth already optimizing precede replacement.
    // REPLACED-MACHINE-DELETE-ASKS (12-28): the replacement does one real unit of work before the old machine may leave.
    // Its work folder ('store') is also tried once while it is prepared.
    const work = (step: string) => async () => { actions.push(step); return null; };
    d.tryWork = { think: work('think'), commit: work('commit'), store: work('store') };
    const growthActions = ['describe-instances', 'describe-volumes', 'send-command', 'wait', 'get-command-invocation', 'describe-volumes-modifications'];
    const devices = [{ hostname: String(host), id: 'old', name: host + '.test' }];
    const network = await tailnet('synthetic', (async (_url: string, init: RequestInit) => {
      if (init.method === 'DELETE') {
        actions.push('delete-device');
        devices.splice(0, 1);
      }
      if (init.method === 'POST') {
        actions.push('reuse');
        devices[0]!.name = JSON.parse(String(init.body)).name + '.test';
      }
      return Response.json({ devices });
    }) as typeof fetch);
    const observe: typeof observeMachine = (root, h, row, deps) => observeMachine(root, h, row, deps, {
      network: async () => network,
      inventory: async () => ({ providers: [], hosts: [{ provider: 'aws', id: 'i-sim', name: host, state: 'running', protected: null }] }),
      run: async (_bin, _service, step) => {
        actions.push(step);
        if (step === 'describe-instance-attribute') return '{"DisableApiTermination":{"Value":false}}';
        if (step === 'describe-volumes') return JSON.stringify({ Volumes: [{ VolumeId: 'vol-sim', State: 'in-use', Size: 200 }] }); // 출처: #50226 — replacement threshold
        if (step === 'send-command') return JSON.stringify({ Command: { CommandId: 'sim-command' } });
        if (step === 'get-command-invocation') return JSON.stringify({ StandardOutputContent: 'guest_kb=100:100' });
        if (step === 'describe-volumes-modifications') return JSON.stringify({ VolumesModifications: [{ ModificationState: 'optimizing' }] });
        if (step === 'describe-instances') return JSON.stringify({ Reservations: [{ Instances: [{ InstanceId: 'i-sim', RootDeviceName: '/dev/xvda', BlockDeviceMappings: [{ DeviceName: '/dev/xvda', Ebs: { VolumeId: 'vol-sim', DeleteOnTermination: !retain } }] }] }] });
        if (step === 'wait' || step === 'terminate-instances') return '{}';
        throw Error('Unexpected fake command: ' + step);
      },
      hosts: () => Object.keys(w.registry).map(fresh => {
        devices.push({ hostname: fresh, id: 'new', name: fresh + '.test' });
        actions.push('verify');
        if (yesTaken) {
          const s = OpsValueStore.open(stateRoot)!;
          s.unset('machine-lifecycle.yaml#replace_deletes', 'GUARDIAN', 'taken back', now.toISOString()); s.close(); invalidateOpsValues();
        }
        return { ...worker, host: fresh, readiness: { verdict: 'ready', at: measuredAt, failed: [] } };
      }),
    });
    await tickTriggers(db, { now: () => now, vars, postCard: async () => 'card', scheduleAction: async () => {},
      runGraph: async (graph, input, runId) => runGraph(resolve(repo, graph.file), { input, runId, quiet: true, deps: {
        root: stateRoot, runBash: async (command, opts) => {
          expect(command).toContain('machine-trigger.ts');
          const ctx = JSON.parse(readFileSync(opts!.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          const result = await machineTrigger(ctx, false, d, hosts, observe);
          return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
        },
      } }),
    });
    if (retain) {
      expect(actions).toEqual([...growthActions, 'describe-instance-attribute', 'describe-instances']);
      expect(w.calls.some(c => c.startsWith('launch:'))).toBe(false);
      expect(listTriggers(db)[0]?.lastStatus).toBe('exception');
      return;
    }
    if (yesTaken) {
      expect(actions).toEqual([...growthActions, 'describe-instance-attribute', 'describe-instances', 'store', 'verify', 'think', 'commit', 'store']);
      expect(readResourceLedger(worldLedgerPath).some(e => e.event === 'world-actor' && e.actor.host === host && e.actor.meta?.registryState === 'retired')).toBe(false);
      return;
    }
    expect(actions).toEqual([...growthActions, 'describe-instance-attribute', 'describe-instances', 'store', 'verify', 'think', 'commit', 'store', 'delete-device', 'terminate-instances', 'wait', 'reuse']);
    expect(listTriggers(db)[0]?.lastStatus).toBe('done');
    expect(existsSync(join(stateRoot, 'machine-lifecycle/sweep-last.jsonl'))).toBe(true);
    expect(w.fleet().workers).toMatchObject([{ market: 'spot', fixed: true, type: 'r8g.2xlarge', provider: 'aws', state: 'ready' }]);
    expect(readResourceLedger(worldLedgerPath).some(e => e.event === 'world-actor' && e.actor.host === host && e.actor.meta?.registryState === 'retired')).toBe(true);
    expect((await machineTrigger({ input: { vars, stage: 'live' } }, false, d, hosts, observe)).plan).toEqual([]);
  } finally { db.close(); w.restoreEnv(); rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);

test('distinct failures replace once, stale and HQ facts are ignored, guarded idle drains without provisioning', async () => {
  const stateRoot = mkdtempSync('/tmp/machine-facts-');
  const w = spotWorld(stateRoot);
  try {
    const d = w.deps();
    const ctx = { input: { stage: 'live', vars: { stateRoot, seatState: d.seatState } } };
    const hosts = () => [{ ...worker, preemptible: true }, { ...worker, host: 'control', hq: true }, { ...worker, host: 'stale' }];
    const calls: string[] = [];
    const observe: typeof observeMachine = async (root, h, event) => {
      await machineLifecycle(root, h, event, {
        provision: async () => { calls.push('launch'); return 'fresh'; },
        join: async () => {}, verify: async () => true, live: () => {},
        withdraw: () => { calls.push('withdraw'); }, busy: () => false,
        retire: () => { calls.push('retire'); }, deleteDevice: async () => {}, terminate: async () => {},
        reuse: async () => {}, escalate: () => { calls.push('failed'); },
      });
    };
    mkdirSync(join(stateRoot, 'host-readiness'));
    for (const offset of [3, 3, 2, 1]) {
      const measuredAt = new Date(d.now.getTime() - offset * 1000).toISOString();
      const row = { host: worker.host, measuredAt, outcome: 'not-ready' };
      writeFileSync(join(stateRoot, 'host-readiness/last.json'), JSON.stringify({ results: [
        row, { ...row, host: 'control', diskPercent: 100 }, { ...row, host: 'stale', measuredAt: new Date(0).toISOString(), diskPercent: 100 },
      ] }));
      const result = await machineTrigger(ctx, false, d, hosts, observe);
      expect(result.outcome).toBe('ok');
      if (offset > 1) expect(calls).toEqual([]);
    }
    expect(calls).toEqual(['launch', 'withdraw', 'retire']);
    await machineTrigger(ctx, false, d, hosts, observe, worker.host);
    expect(calls.slice(3)).toEqual(['withdraw', 'retire']);
  } finally { w.restoreEnv(); rmSync(stateRoot, { recursive: true, force: true }); }
});

/** aws9 on 12-23: a hand-over stopped on 12-22 06:34 and left it «draining» with no successor on record, while it kept working. The first
 *  pass after the trigger is switched on must not drain, retire or delete it. */
const cut = [
  { name: 'passes its check', outcome: 'ready', ends: 'ready', asked: 0 },
  { name: 'fails its check with a job on it', outcome: 'not-ready', job: true, ends: 'ready', asked: 0 },
  { name: 'fails its check and does nothing', outcome: 'not-ready', ends: 'draining', asked: 1 },
  { name: 'does not answer', outcome: 'unreachable', ends: 'draining', asked: 1 },
  { name: 'called idle while a person has said yes, no successor', outcome: 'idle', yes: true, ends: 'draining', asked: 1 },
  { name: 'its successor is on record, no yes', outcome: 'ready', successor: 'fresh', ends: 'ready', asked: 0 },
  { name: 'the hand-over still runs in another process', outcome: 'ready', running: true, ends: 'draining', asked: 0 },
  // The replacement of a fixed machine is fixed and may run on a spot offer (the hand-over test above makes one). It was drained, taken out of the
  // registry and off the network, and only then refused at the end: a paid machine without a name.
  { name: 'none: a working one on a spot offer is called idle', from: 'ready', market: 'spot', outcome: 'idle', ends: 'ready', asked: 1 },
  { name: 'none: a working one on a spot offer fails its check', from: 'ready', market: 'spot', outcome: 'not-ready', ends: 'ready', asked: 0 },
];
for (const c of cut) test('test universe · a fixed machine left «draining» half way: ' + c.name, async () => {
  const stateRoot = mkdtempSync('/tmp/machine-cut-');
  const worldLedgerPath = resourceLedgerPath(stateRoot), now = new Date('2026-12-23T00:30:00Z');
  const asked: string[] = [];
  const w = spotWorld(stateRoot, { now, worldLedgerPath, placedBatches: () => ({}), askOp: key => { asked.push(key); } });
  try {
    const d = w.deps();
    const { host } = worker;
    d.deskJobs = () => c.job ? [{ status: 'running', host }] as never : [];
    d.resAsync = async () => ({ status: 0, stdout: '0 0 0 1/2 3\n8\n', stderr: '' });
    expect(writeHost({ host, op: 'add', by: 'loop:guardian', kind: 'vm', health: 'ready', reason: 'Synthetic worker', addTags: [...worker.tags] },
      { ledgerPath: worldLedgerPath, now }).result).toBe('applied');
    saveFleet(d, { ...emptyFleet(), workers: [{ host, fixed: true, market: c.market ?? 'on-demand', provider: 'aws', region: 'r', type: 'r8g.2xlarge', offerId: 'o', instanceId: 'i-sim',
      tailnetIp: '100.64.0.9', hourlyUsd: 0.5, roles: ['test'], ncpu: 8, state: c.from ?? 'draining', why: 'Machine lifecycle', launchedAt: '2026-12-21T17:10:22Z', stateAt: '2026-12-21T21:34:36Z' } as SpotWorker] });
    const dir = join(stateRoot, 'machine-lifecycle'); mkdirSync(dir);
    writeFileSync(join(dir, host + '.json'), JSON.stringify({ at: '2026-12-22T19:04:39Z', failures: 1, successor: c.successor }));
    if (c.running) writeFileSync(join(dir, host + '.json.pending'), 'x');
    if (c.yes) expect((await setOpsValue({ key: 'machine-lifecycle.yaml#replace_deletes', value: 1, by: 'DIRECTOR', why: 'CEO «Synthetic yes»' }, { stateRoot, now })).ok).toBe(true);
    const touched: string[] = [];
    const pass = (minute: number) => observeMachine(stateRoot, { ...worker }, { measuredAt: new Date(+now + minute * 60_000).toISOString(), outcome: c.outcome }, d, {
      network: async () => { touched.push('network'); throw Error('not here'); }, inventory: async () => { throw Error('not here'); },
      run: async (_bin, _service, step) => { touched.push(step); return '{}'; }, hosts: () => [worker],
    });
    await pass(0);
    const row = () => loadFleet(d.root).workers.find(x => x.host === host)!;
    expect([row().state, asked.length, touched]).toEqual([c.ends as never, c.asked, []]);
    // back at work = its capacity row, which the withdrawal removed, is there again; without it no work is sent to it
    if (!c.from) expect(host in w.registry).toBe(c.ends === 'ready');
    if (c.ends === 'draining' || c.from) { await pass(5); expect([row().state, asked.length, touched]).toEqual([c.ends as never, c.asked, []]); } // asked once
    expect(row().endedAt).toBeUndefined();
    expect(readResourceLedger(worldLedgerPath).some(e => e.event === 'world-actor' && e.actor.meta?.registryState === 'retired')).toBe(false);
  } finally { w.restoreEnv(); invalidateOpsValues(); rmSync(stateRoot, { recursive: true, force: true }); }
});
