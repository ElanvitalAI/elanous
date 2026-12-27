import { healing } from '../../../res-graphs/supply-value.js';
import { spawnSync } from 'node:child_process';
import { tailnet } from '../../../res-graphs/machine-live.js';
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { machineLifecycle, type MachineDoors } from '../../../res-graphs/machine-lifecycle.js';
import { consumeScale, freeName } from '../../../res-graphs/machine-scale.js';
import { justifyExpansion, scene as scaleScene } from './GOAL-MACHINE-LIFECYCLE-SCALE-OUT-PROOF.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { runSpotNode, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { hostRowOf } from '../../../kit/host-source/index.js';
import { machineSwitchesOn } from '../ops/machine-switches.js';
import { scene as leakScene, ageClaim, claimLeakProof, staleClaimProof } from './GOAL-MACHINE-LIFECYCLE-CLAIM-LEAK-PROOF.js';
function scene(paid = true, preemptible = false, ready = true) {
  const root = mkdtempSync(join(tmpdir(), 'machine-sim-'));
  const calls: string[] = [];
  const h = { host: 'worker', paid, preemptible, paidApproved: true, hq: false, roles: [], health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' } as const;
  const doors: MachineDoors = {
    async provision() { calls.push('launch'); return 'fresh'; },
    async join(name) { calls.push('join ' + name); }, async verify() { calls.push('verify'); return ready; },
    live() { calls.push('live'); }, withdraw() { calls.push('withdraw'); }, busy() { calls.push('work finished'); return false; },
    retire() { calls.push('retired'); }, async deleteDevice() { calls.push('deleted'); },
    async terminate() { calls.push('terminated'); }, async reuse() { calls.push('reuse'); }, escalate(step) { calls.push('fault ' + step); },
  };
  const tick = async (n: number, diskPercent = 96, outcome = 'ready') => (await machineSwitchesOn(root), machineLifecycle(root, h, { measuredAt: new Date(n).toISOString(), diskPercent, outcome }, doors));
  return { calls, tick, root, doors };
}
test('failed provision releases the claim and escalates once per run', claimLeakProof);
test('only expired abandoned claims are recovered and logged', staleClaimProof);
test('an expired claim stays protected while its owner is running', async () => {
  const s = leakScene();
  s.doors.provision = async () => {
    ageClaim(s.claim);
    await s.tick(2);
    expect(existsSync(s.claim)).toBe(true);
    return 'fresh';
  };
  await s.tick(1);
  expect(s.rows().filter(r => r.step === 'decide').map(r => r.outcome)).toEqual(['replace', 'keep']);
  expect(existsSync(s.claim)).toBe(false);
});
test('failure details are bounded and redacted before logging or escalating', async () => {
  const s = leakScene();
  s.doors.provision = async () => { throw Error('HTTP 401 API_KEY=abc\nprivate'); };
  await expect(s.tick(1)).rejects.toThrow();
  expect(s.calls).toEqual(['fault provision: HTTP 401 API_KEY=***']);
  s.doors.provision = async () => { throw Error('x'.repeat(500)); };
  await expect(s.tick(2)).rejects.toThrow();
  expect(s.rows().filter(r => r.step === 'provision').map(r => r.error)).toEqual(['HTTP 401 API_KEY=***', 'x'.repeat(160)]);
});
test('96% fixed worker drains after readiness, frees the name first', async () => {
  const s = scene(); await s.tick(1);
  expect(s.calls).toEqual(['launch', 'join fresh', 'verify', 'live', 'withdraw', 'work finished', 'retired', 'deleted', 'terminated', 'reuse']);
  expect(readFileSync(join(s.root, 'machine-lifecycle/ledger.jsonl'), 'utf8')).toContain('"reason":"disk"');
});
test('spot requires three distinct failures and keeps its generated name', async () => {
  const s = scene(true, true);
  for (const n of [1, 1, 2]) await s.tick(n, 10, 'not-ready');
  expect(s.calls).toEqual([]);
  await s.tick(3, 10, 'not-ready');
  expect(s.calls.at(-1)).toBe('terminated');
});
test('local reports only and failed verification leaves old worker alone', async () => {
  const local = scene(false); await local.tick(1); expect(local.calls).toEqual([]);
  const s = scene(true, false, false); await expect(s.tick(1)).rejects.toThrow();
  expect(s.calls).toEqual(['launch', 'join fresh', 'verify', 'fault verify: Not ready']);
});
test('idle waits for in-flight work before retiring, without a launch', async () => {
  const s = scene(true, true);
  let running = true;
  s.doors.busy = () => running;
  s.doors.wait = async () => { s.calls.push('completed'); running = false; };
  await s.tick(1, 10, 'idle');
  expect(s.calls).toEqual(['withdraw', 'completed', 'retired', 'deleted', 'terminated']);
});
test('device deletion failure blocks name reuse and replay of the same measurement', async () => {
  const s = leakScene();
  s.doors.deleteDevice = async () => { throw Error('permission'); };
  await expect(s.tick(1)).rejects.toThrow();
  await s.tick(1);
  expect(existsSync(s.claim)).toBe(false);
  expect(s.calls.filter(c => c === 'launch')).toHaveLength(1);
  expect(s.calls).not.toContain('reuse');
});
test('the API confirms removal before assigning the fixed name', async () => {
  const devices = ['worker', 'fresh'].map(hostname => ({ hostname, id: hostname, name: hostname + '.test' }));
  const calls: string[] = [];
  const net = await tailnet('synthetic', (async (url: string, init: RequestInit) => {
    if (init.method === 'DELETE') { devices.shift(); calls.push(url); }
    if (init.method === 'POST') { devices[0]!.name = JSON.parse(String(init.body)).name + '.test'; calls.push(url); }
    return Response.json({ devices });
  }) as typeof fetch);
  await net.remove(await net.lookup('worker'));
  await net.rename('fresh', 'worker');
  expect(calls.map(c => new URL(c).pathname)).toEqual(['/api/v2/device/worker', '/api/v2/device/fresh/name']);
});

test('fixed names fill the lowest registry gap', () => {
  expect(freeName('sim', new Set(['sim1', 'sim3']))).toBe('sim2');
});
test('scale-out from guardian facts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scale-sim-'));
  try {
    const result = await scaleScene(root);
    expect(result.gate).toEqual(['provision gate', 'join', 'verify', 'live']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('fixed launch uses the golden offer and publishes an approved on-demand VM in the world', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'scale-live-'));
  const ledgerPath = resourceLedgerPath(stateRoot);
  const w = spotWorld(stateRoot, { worldLedgerPath: ledgerPath,
    stageSlots: () => ({ stages: { test: { queueDepth: 4, lane: { roomAll: 0 } } } }) });
  try {
    const d = w.deps();
    for (const key of ['max_fixed_gate', 'max_fixed_test_shard', 'cooldown_min', 'demand_threshold'])
      expect((await setOpsValue({ key: 'machine-lifecycle.yaml#' + key, value: 2, by: 'GUARDIAN', why: 'Synthetic limits' }, { stateRoot })).ok).toBe(true);
    await machineSwitchesOn(stateRoot);
    justifyExpansion(d, stateRoot, 'test');
    d.newWorkHold = () => null;
    healing(stateRoot, 'recovering', 'capability-restore', new Date(+w.now + 7200000));
    d.machineScale = { stateRoot, world: () => ({ hosts: [{ host: 'recovering', roles: ['gate'], paid: false, paidApproved: false, health: 'unhealthy',
      registryHealth: 'degraded', source: 'ledger', priority: 1, ncpu: 8, hq: false, note: null,
      readiness: { verdict: 'not-ready', failed: ['base'], at: w.now.toISOString() } }, ...Object.keys(w.registry).map((host): import('../../../kit/resource-facts/types.js').HostFact => ({
      host, roles: ['gate'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1,
      ncpu: null, note: null, source: 'ledger', readiness: { verdict: 'ready', at: w.now.toISOString(), failed: [] },
    }))] }) };
    await runSpotNode('facts', d);
    expect(w.calls.some(call => call.startsWith('launch:'))).toBe(false);
    await consumeScale(d);
    const [vm] = w.fleet().workers;
    expect(vm).toMatchObject({ fixed: true, market: 'on-demand', state: 'ready', roles: ['gate'] });
    expect(w.registry[vm!.host]).toMatchObject({ paid: true, paidApproved: true, preemptible: false });
    const host = resourceFacts({ ledgerPath, policyFile: join(stateRoot, 'empty.json'), fresh: true }).hosts.find(h => h.host === vm!.host)!;
    expect(host).toMatchObject({ paid: true, paidApproved: true, preemptible: false, registryHealth: 'ready' });
    expect(host.tags).toContain('role:gate');
    expect(hostRowOf(host).lifecycle).toBe('on-demand');
  } finally { w.restoreEnv(); rmSync(stateRoot, { recursive: true, force: true }); }
}, 30000);
test('the fixed name passes the actuator only for an explicit on-demand launch', () => {
  const offer = loadSpotPolicy().offers.find(o => o.market === 'on-demand')!;
  const home = mkdtempSync(join(tmpdir(), 'fixed-actuator-'));
  try {
    const launch = (fixed: boolean, market: string) => spawnSync('bash', [
      'scripts/res/spot-actuator.sh', 'launch', offer.provider + '1', JSON.stringify({ ...offer, fixed, market, sshKey: join(home, 'missing-key') }),
    ], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    // #49526: fixed names require both the explicit flag and on-demand billing.
    for (const result of [launch(false, offer.market), launch(true, 'spot')]) {
      expect(result.status).toBe(2);
      expect(JSON.parse(result.stdout).error).toBe('Invalid host or market for launch: ' + offer.provider + '1');
    }
    const accepted = launch(true, offer.market);
    expect(accepted.status).toBe(2);
    expect(accepted.stderr).toContain('HQ ssh key');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
