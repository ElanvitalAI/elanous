// GUARDIAN-RES-SPOT-KNOWN — the VM ledger fold and the RES patrol scene (launch 3 spot → known ⊕ charged → reclaim → still known 0).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guardianVmsFromMeter, loadGuardianVmPolicy, parseGuardianVmPolicy, readGuardianVms } from './guardian-vms.js';
import { patrolVms } from './patrol-run.js';
import { resolveResPolicy } from './policy.js';
import { runSpotKnownScene, spotKnownSceneOk } from '../ux-sim/sim-world/supervisors/goal-guardian-res-spot-known-proof.js';

const row = (o: Record<string, unknown>) => JSON.stringify({ result: 'confirmed', provider: 'aws', ...o });

describe('guardian VMs from the VM ledger', () => {
  test('policy YAML loads (owner sources incl. guardian-spot) and rejects a malformed file', () => {
    expect(loadGuardianVmPolicy().ownerSources).toContain('guardian-spot');
    expect(() => parseGuardianVmPolicy('owner_sources: []\nmeter_path: x')).toThrow();
  });
  test('last confirmed row per host decides; only owner-source starts are the guardian\'s; price comes from the row', () => {
    const meter = [
      row({ ts: '2026-12-10T23:00:00Z', host: 'spot-x', instanceId: 'i-x', action: 'start', hourlyUsd: 0.1, market: 'spot', source: 'guardian-spot' }),
      row({ ts: '2026-12-10T23:00:00Z', host: 'spot-y', instanceId: 'i-y', action: 'start', hourlyUsd: 0.2, market: 'spot', source: 'guardian-spot' }),
      row({ ts: '2026-12-10T23:30:00Z', host: 'spot-y', instanceId: 'i-y', action: 'stop', hourlyUsd: 0.2, market: 'spot', source: 'guardian-spot' }),
      row({ ts: '2026-12-10T23:00:00Z', host: 'human-vm', action: 'start', source: 'out-of-band' }),
      row({ ts: '2026-12-10T23:00:00Z', host: 'spot-z', action: 'start', result: 'failed', source: 'guardian-spot' }),
      '{torn',
    ].join('\n');
    expect(guardianVmsFromMeter(meter, { ownerSources: ['guardian-spot'] })).toEqual([
      { host: 'spot-x', instanceId: 'i-x', provider: 'aws', market: 'spot', hourlyUsd: 0.1, startedAt: '2026-12-10T23:00:00Z', source: 'guardian-spot' },
    ]);
  });
  test('null / primitive ledger lines are skipped, not thrown', () => {
    expect(guardianVmsFromMeter(['null', '7', '"x"', row({ ts: 't', host: 'spot-x', action: 'start', source: 'guardian-spot' })].join('\n'), { ownerSources: ['guardian-spot'] }).map((g) => g.host)).toEqual(['spot-x']);
  });
  test('a missing ledger reads no VMs; an unreadable one throws (the patrol records it unmeasured)', () => {
    const root = mkdtempSync(join(tmpdir(), 'gvm-'));
    try {
      expect(readGuardianVms(root, { ownerSources: ['guardian-spot'], meterPath: 'none.jsonl' })).toEqual([]);
      mkdirSync(join(root, 'dir.jsonl'));
      expect(() => readGuardianVms(root, { ownerSources: ['guardian-spot'], meterPath: 'dir.jsonl' })).toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('reclaim + relaunch under the same name: the ledger instance id wins over an older terminated row', () => {
    const policy = resolveResPolicy({ policy: { cloudHosts: [] } });
    const g = guardianVmsFromMeter(row({ ts: 't', host: 'spot-x', instanceId: 'i-new', action: 'start', hourlyUsd: 0.1, source: 'guardian-spot' }), { ownerSources: ['guardian-spot'] });
    expect(patrolVms(policy, [
      { id: 'i-old', name: 'elanous-spot-x', state: 'terminated', protected: null },
      { id: 'i-new', name: 'elanous-spot-x', state: 'running', protected: null },
    ], g)).toEqual([{ host: 'spot-x', state: 'running', guardian: true }]);
  });
  test('inventory claims a guardian VM by instance id and marks it guardian; an unlisted running VM stays unknown', () => {
    const policy = resolveResPolicy({ policy: { cloudHosts: [] } });
    const g = guardianVmsFromMeter(row({ ts: '2026-12-10T23:00:00Z', host: 'spot-x', instanceId: 'i-x', action: 'start', hourlyUsd: 0.1, source: 'guardian-spot' }), { ownerSources: ['guardian-spot'] });
    expect(patrolVms(policy, [
      { id: 'i-x', name: 'elanous-spot-x', state: 'running', protected: null },
      { id: 'i-other', name: 'stray-vm', state: 'running', protected: null },
    ], g)).toEqual([{ host: 'spot-x', state: 'running', guardian: true }, { host: 'stray-vm', state: 'running' }]);
  });
});

describe('scene: guardian launches 3 spot → RES knows them the same tick → reclaim', () => {
  test('unknown-vm 0 · spend = 3 ledger prices · reclaim keeps unknown 0 · the old (no-ledger) patrol cards all 3', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spot-known-'));
    try {
      const r = await runSpotKnownScene(root);
      expect(r.launched.unknownVm).toEqual([]);
      expect(r.launched.spendUsd).toBeCloseTo(r.launched.expectedSpendUsd, 9);
      expect(r.control.unknownVm).toEqual(['elanous-spot-sim-a', 'elanous-spot-sim-b', 'elanous-spot-sim-c']);
      expect(r.reclaimed.unknownVm).toEqual([]);
      expect(r.reclaimed.spendUsd).toBe(0);
      expect(spotKnownSceneOk(r)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
