import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSelfUpdate } from '../../../cli/self-update.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { liveReadinessGate, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { laneCounts, railCanary, regressions } from '../../../kit/host-readiness/rail-canary.js';
import { rollout } from '../../../kit/host-readiness/rollout.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';

const now = Date.now();
const policy = loadReadinessPolicy();
const contract = loadReadinessContract();
const repo = resolve(import.meta.dir, '../../../..');
function worker(i: number, pass = false, at = now): HostFact {
  return { host: 'fixture-' + i, health: 'healthy', registryHealth: 'ready', source: 'ledger',
    roles: ['gate', 'hand'], hq: false, paid: false, paidApproved: false, priority: i, ncpu: null, note: null,
    readiness: { verdict: 'ready', at: new Date(at).toISOString(), failed: [],
      passed: [...contract.checks.keys()].filter(id => pass || id !== 'tailnet_name') } };
}

test('#49112: unproven machine, lane and role checks stay visible without draining placement', () => {
  const hosts = [worker(1), worker(2)];
  const gate = liveReadinessGate(now, hosts);
  expect(gate.info?.join(' ')).toContain('host.tailnet_name');
  expect(laneCounts(hosts, now, gate)).toMatchObject({ pregate: 2, tsc: 2, 'ta-launch': 2 });
  const lanes = new Map(contract.lanes);
  lanes.set('ta-launch', new Set([...lanes.get('ta-launch')!, 'tailnet_name']));
  const proposed = { ...contract, lanes, roles: { ...contract.roles, hand: ['tailnet_name'] } };
  const one = worker(3, true);
  const stale = worker(4, true, 0);
  const evidence = [...hosts, one, one, stale, { ...worker(5, true), state: 'retired' as const }];
  const observing = rollout(policy, proposed, null, evidence, now, 2);
  expect(observing.info.join(' ')).toContain('ta-launch.tailnet_name observed on 1/2');
  expect(laneCounts(hosts, now, observing)).toMatchObject({ 'ta-launch': 2, 'hand-placement': 2 });
  const proven = [...hosts, one, worker(6, true)];
  expect(laneCounts(proven, now, rollout(policy, proposed, null, proven, now, 2)))
    .toMatchObject({ pregate: 2, 'ta-launch': 2, 'hand-placement': 2 });
});

test('a placement runtime change waits for joint evidence, then gates the action', () => {
  const placement = structuredClone(contract.placement!);
  placement.actions['fleet-goal']!.runtime = 'new-runtime';
  const lanes = new Map(contract.lanes).set('new-runtime', new Set(['base', 'tailnet_name']));
  const proposed = { ...contract, placement, lanes };
  const hosts = [worker(1), worker(2, true)];
  const observe = rollout(policy, proposed, null, hosts, now, 2);
  expect(observe.info.join(' ')).toContain('Placement info: fleet-goal.new-runtime');
  expect(laneCounts(hosts, now, observe)['action.fleet-goal']).toBe(2);
  hosts.push(worker(3, true));
  expect(laneCounts(hosts, now, rollout(policy, proposed, null, hosts, now, 2))['action.fleet-goal']).toBe(2);
});

test('exactly half survives, a larger loss or zero refuses even when another lane grows', () => {
  expect(regressions({ a: 4, b: 3, c: 1, d: 0, e: 1 }, { a: 2, b: 1, c: 0, d: 0, e: 5 }))
    .toEqual(['b 3 -> 1', 'c 1 -> 0']);
});

test('dev rail runs candidate admission before install and hands the failed counts to the inbox', async () => {
  const root = mkdtempSync(join(tmpdir(), 'readiness-rail-'));
  try {
    const hosts = [worker(1), worker(2)];
    expect(await railCanary(repo, 'same', root, hosts)).toBeNull();
    const dir = join(root, 'src/kit/host-readiness');
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'scripts/install.sh'), 'exit 1');
    // Replay the broken build: promote every machine requirement without probe evidence.
    const source = JSON.stringify(join(repo, 'src/kit/host-readiness'));
    writeFileSync(join(dir, 'rail-canary.ts'), `
      const { laneCounts: count } = await import(${source} + '/rail-canary.ts');
      const { liveReadinessGate } = await import(${source} + '/index.ts');
      export function laneCounts(hosts, now) {
        const gate = liveReadinessGate(now, hosts);
        gate.contract.promoted = gate.contract.hostChecks;
        return count(hosts, now, gate);
      }`);
    let runs = 0;
    const result = await runSelfUpdate({ dev: true, from: root }, {
      installRoot: root, stateDir: root, readinessHosts: hosts, out: { log() {}, error() {} },
      git: (_, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? root : 'a'.repeat(40), stderr: '' }),
      run: () => { runs++; throw Error('installer started'); },
    });
    expect(result.exitCode).toBeGreaterThan(0);
    expect(result.reason).toContain('pregate 2 -> 0');
    expect(runs).toBe(0);
    expect(failures(root)).toHaveLength(1);
    expect(JSON.parse(failures(root)[0]!.evidence!)).toMatchObject({ before: { tsc: 2 }, after: { tsc: 0 } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
