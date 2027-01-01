// RECOVERY-SKIP-LIVE-HOST (12-21 05:28Z): machine recovery retired three r7i spot bodies serving ta-launch since 01:10Z because a
// 4h-old verify fault still read as a failed enrollment. A host in service now is enrolled — the record closes, no cleanup.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HostFact } from '../kit/resource-facts/types.js';
import { enrolledLive, recoverMachines } from './machine-recovery.js';
import type { SpotDeps } from './spot-workers.js';

const H = 'spot-aws-live-1';
const now = new Date('2026-12-21T05:28:00Z');
const readyAt = new Date(now.getTime() - 60_000).toISOString();
function world(fact: Partial<HostFact>) {
  const root = mkdtempSync(join(tmpdir(), 'recovery-live-'));
  mkdirSync(join(root, 'spot-workers'), { recursive: true });
  mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
  writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers: [{ host: H, offerId: 'o', provider: 'aws', market: 'spot',
    region: 'r', zone: 'z', type: 't', instanceId: 'i-1', publicIp: null, tailnetIp: '100.64.0.1', hourlyUsd: 1, state: 'ready',
    launchedAt: '2026-12-21T01:07:00Z', stateAt: '2026-12-21T01:10:00Z' }], preemptions: [], lastLaunchAt: null }));
  writeFileSync(join(root, 'machine-lifecycle', 'ledger.jsonl'), JSON.stringify({ at: '2026-12-21T01:10:19Z', actor: 'GUARDIAN', old: 'aws4',
    fresh: H, reason: 'disk', step: 'autopsy', outcome: 'ok', fault: 'verify' }) + '\n');
  const f = { host: H, roles: ['hand'], hq: false, state: 'active', health: 'healthy', registryHealth: 'ready', preemptible: true,
    readiness: { verdict: 'ready', at: readyAt, failed: [] }, ...fact } as unknown as HostFact;
  const d = { root, now, askOp: () => {} } as unknown as SpotDeps;
  return { root, d, hosts: () => [f] };
}

describe('machine recovery never cleans up a host in service', () => {
  test('enrolledLive: active · registry ready · readiness ready', () => {
    const f = { host: H, roles: [], hq: false, registryHealth: 'ready', readiness: { verdict: 'ready', at: readyAt, failed: [] } } as unknown as HostFact;
    expect(enrolledLive(f)).toBe(true);
    expect(enrolledLive({ ...f, registryHealth: 'onboarding' } as HostFact)).toBe(false);
    expect(enrolledLive({ ...f, state: 'retired' } as HostFact)).toBe(false);
    expect(enrolledLive(undefined)).toBe(false);
  });
  test('an old verify fault on a live host closes with a live row · no plan · not pending', async () => {
    const { root, d, hosts } = world({});
    const plan: { host: string; reason: string; failures: number; action: string }[] = []; const failed: string[] = [];
    const pending = await recoverMachines(root, d, hosts, [], false, plan, failed);
    expect(plan).toEqual([]); expect(failed).toEqual([]); expect(pending.has(H)).toBe(false);
    const last = JSON.parse(readFileSync(join(root, 'machine-lifecycle', 'ledger.jsonl'), 'utf8').trim().split('\n').pop()!);
    expect(last).toMatchObject({ fresh: H, step: 'live', fault: '' });
    const again: typeof plan = [];
    await recoverMachines(root, d, hosts, [], true, again, failed);
    expect(again).toEqual([]);
  });
  test('unmatched new hosts and their originals remain pending and notify OP across ticks', async () => {
    for (const workers of [[], [{ host: H, state: 'failed', launchedAt: '2026-12-21T02:00:00Z' }]]) {
      const { root, d, hosts } = world({ registryHealth: 'onboarding' });
      writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers, preemptions: [], lastLaunchAt: null }));
      const notices: string[] = [];
      d.askOp = (key: string, message: string) => { notices.push(key + ' ' + message); };
      for (let tick = 0; tick < 2; tick++) {
        const plan: { host: string; reason: string; failures: number; action: string }[] = [];
        const pending = await recoverMachines(root, d, hosts, [], false, plan, []);
        expect([...pending].sort()).toEqual(['aws4', 'spot-aws-live-1']);
        expect(plan).toEqual([]);
      }
      expect(notices.length).toBe(2);
      expect(notices[0]).toContain('spot-aws-live-1');
    }
  });
  test.each([['after', '2026-12-21T05:00:00Z'], ['before', '2026-12-21T01:09:00Z']])('a machine that ended %s its failure was written closes its open row once and asks nobody', async (_, endedAt) => {
    const { root, d, hosts } = world({ registryHealth: 'onboarding' });
    const fleetPath = join(root, 'spot-workers', 'fleet.json'), fleet = JSON.parse(readFileSync(fleetPath, 'utf8')), asked: string[] = [];
    d.askOp = key => { asked.push(key); };
    const tick = async (over: object) => {
      Object.assign(fleet.workers[0], { state: 'failed', endedAt }, over);
      writeFileSync(fleetPath, JSON.stringify(fleet));
      return [...await recoverMachines(root, d, hosts, [], false, [], [])];
    };
    const ledger = () => readFileSync(join(root, 'machine-lifecycle', 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(await tick({ tailnetDeletePending: true })).toEqual([H, 'aws4']);
    expect(ledger()).toHaveLength(1);
    for (let i = 0; i < 2; i++) expect(await tick({ tailnetDeletePending: false })).toEqual([]);
    expect(ledger()).toHaveLength(2);
    expect(ledger()[1]).toMatchObject({ old: 'aws4', fresh: H, step: 'cleanup', outcome: 'ok' });
    expect(asked).toEqual([]);
  });
  test('a host still onboarding keeps its failed-enrollment cleanup plan', async () => {
    const { root, d, hosts } = world({ registryHealth: 'onboarding' });
    const plan: { host: string; reason: string; failures: number; action: string }[] = [];
    const pending = await recoverMachines(root, d, hosts, [], true, plan, []);
    expect(plan.map(p => [p.host, p.action])).toEqual([[H, 'cleanup']]);
    expect(pending.has(H)).toBe(true);
  });
});
