import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath, readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { machineLifecycle } from '../../../res-graphs/machine-lifecycle.js';
import { observeMachine, tailnet } from '../../../res-graphs/machine-live.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'graphs/triggers/guardian-machine-lifecycle.yaml';
const worker = { host: 'fixed-sim', paid: true, paidApproved: true, hq: false, roles: ['test'], health: 'healthy',
  priority: 1, ncpu: null, note: null, source: 'ledger', tags: ['cloud:aws', 'billing:ondemand'] } as const;

for (const retain of [false, true]) test('test universe · GUARDIAN tick → 96% fixed VM · ' + (retain ? 'retained volume blocks launch' : 'golden replacement and retirement'), async () => {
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
    const decl = readTriggerDecl(file, repo);
    expect(registerTrigger(db, decl, { now }).row).toMatchObject({ owner: 'GUARDIAN', supervisor: 'guardian', stage: 'live', cron: '*/5 * * * *' });
    expect((await setOpsValue({ key: 'machine-lifecycle.yaml#period_min', value: 7, by: 'GUARDIAN', why: 'test cadence' },
      { stateRoot, now })).ok).toBe(true);
    expect(listTriggers(db)[0]?.cron).toBe('*/7 * * * *');
    const actions: string[] = [];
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
        return JSON.stringify({ Reservations: [{ Instances: [{ InstanceId: 'i-sim', BlockDeviceMappings: [{ Ebs: { DeleteOnTermination: !retain } }] }] }] });
      },
      hosts: () => Object.keys(w.registry).map(fresh => {
        devices.push({ hostname: fresh, id: 'new', name: fresh + '.test' });
        actions.push('verify');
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
      expect(actions).toEqual(['describe-instance-attribute', 'describe-instances']);
      expect(w.calls.some(c => c.startsWith('launch:'))).toBe(false);
      expect(listTriggers(db)[0]?.lastStatus).toBe('exception');
      return;
    }
    expect(actions).toEqual(['describe-instance-attribute', 'describe-instances', 'verify', 'delete-device', 'terminate-instances', 'wait', 'reuse']);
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
