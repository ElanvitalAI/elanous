import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { formatJointKpi, jointKpi, publishJointAlarms } from './index.js';
import { loadSpotPolicy } from '../../res-graphs/spot-workers.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { hostDispatchLedgerPath, recordHostDispatch } from '../resource-facts/host-spread.js';

function withTempRoot(fn: (root: string, res: string, now: number) => void) {
  const root = mkdtempSync(join(tmpdir(), 'fleet-spot-kpi-test-'));
  const res = join(root, 'RES', 'graph-state');
  try {
    fn(root, res, Date.parse('2026-12-23T03:00:00Z'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function putJson(path: string, data: unknown, now: number) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data));
  utimesSync(path, new Date(now), new Date(now));
}

describe('fleet-spot-kpi edge cases', () => {
  test('recovered placement for the same batch is counted once; conflicting hosts are unmeasured', () => {
    withTempRoot((root, res, now) => {
      const world = resourceLedgerPath(root), events = join(root, 'loop-agents/fleet-conductor/events.jsonl');
      mkdirSync(dirname(world), { recursive: true }); mkdirSync(dirname(events), { recursive: true });
      const actor = (host: string) => ({ event: 'world-actor', at: new Date(now - 3000).toISOString(), by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, registered: true, meta: { registryState: 'retired' } } });
      writeFileSync(world, [actor('old'), actor('other')].map(row => JSON.stringify(row)).join('\n') + '\n');
      mkdirSync(dirname(hostDispatchLedgerPath(root)), { recursive: true }); writeFileSync(hostDispatchLedgerPath(root), '');
      const placement = (host: string, batch: string, at: number) => ({ kind: 'placed', host, batch, ts: new Date(at).toISOString() });
      writeFileSync(events, [placement('old', 'batch-1', now - 2000), placement('old', 'batch-1', now - 1000), placement('old', 'batch-2', now - 1000)].map(row => JSON.stringify(row)).join('\n') + '\n');
      expect(jointKpi(root, now, res).retiredHostSelections).toBe(2);
      writeFileSync(events, [placement('old', 'batch-1', now - 2000), placement('other', 'batch-1', now - 1000)].map(row => JSON.stringify(row)).join('\n') + '\n');
      expect(jointKpi(root, now, res).retiredHostSelections).toBeNull();
    });
  });
  test('counts selections using registry state at decision time', () => {
    withTempRoot((root, res, now) => {
      const world = resourceLedgerPath(root), events = join(root, 'loop-agents/fleet-conductor/events.jsonl');
      mkdirSync(dirname(world), { recursive: true }); mkdirSync(dirname(events), { recursive: true });
      const actor = (at: number, state: string) => ({ event: 'world-actor', at: new Date(at).toISOString(), by: 'GUARDIAN', actor: { id: 'host:old', kind: 'host', mode: 'owner', host: 'old', registered: true, meta: { registryState: state } } });
      writeFileSync(world, [actor(now - 4000, 'active'), actor(now - 2000, 'retired')].map(row => JSON.stringify(row)).join('\n') + '\n');
      writeFileSync(events, [now - 3000, now - 1000].map(at => JSON.stringify({ kind: 'placed', host: 'old', ts: new Date(at).toISOString() })).join('\n') + '\n');
      mkdirSync(dirname(hostDispatchLedgerPath(root)), { recursive: true }); writeFileSync(hostDispatchLedgerPath(root), '');
      expect(jointKpi(root, now, res).retiredHostSelections).toBe(1);
      writeFileSync(events, JSON.stringify({ kind: 'placed', host: 'old' }) + '\n');
      expect(jointKpi(root, now, res).retiredHostSelections).toBeNull();
      writeFileSync(events, JSON.stringify({ kind: 'placed', host: 'old', ts: new Date(now - 5000).toISOString() }) + '\n');
      expect(jointKpi(root, now, res).retiredHostSelections).toBeNull();
      writeFileSync(events, JSON.stringify({ kind: 'placed', host: 'old', ts: new Date(now + 1).toISOString() }) + '\n');
      expect(jointKpi(root, now, res).retiredHostSelections).toBeNull();
    });
  });
  test('counts fleet placements on retired and removed registry hosts, with zero target', () => {
    withTempRoot((root, res, now) => {
      const file = resourceLedgerPath(root), events = join(root, 'loop-agents/fleet-conductor/events.jsonl');
      mkdirSync(dirname(file), { recursive: true }); mkdirSync(dirname(events), { recursive: true });
      const actor = (host: string, state: string) => ({ event: 'world-actor', at: new Date(now).toISOString(), by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, registered: true, meta: { registryState: state } } });
      writeFileSync(file, [actor('old', 'retired'), actor('gone', 'removed'), actor('ok', 'active')].map(row => JSON.stringify(row)).join('\n') + '\n');
      mkdirSync(dirname(hostDispatchLedgerPath(root)), { recursive: true });
      writeFileSync(hostDispatchLedgerPath(root), '');
      const placed = (host: string) => ({ kind: 'placed', host, ts: new Date(now).toISOString() });
      writeFileSync(events, [placed('user@old'), placed('gone'), placed('ok'), placed('old')].map(row => JSON.stringify(row)).join('\n') + '\n');
      expect(jointKpi(root, now, res)).toMatchObject({ retiredHostSelections: 3, retiredHostSelectionsTarget: 0 });
      writeFileSync(events, JSON.stringify(placed('ok')) + '\n');
      expect(jointKpi(root, now, res).retiredHostSelections).toBe(0);
      writeFileSync(events, JSON.stringify(placed('unknown')) + '\n');
      expect(jointKpi(root, now, res).retiredHostSelections).toBeNull();
      writeFileSync(events, '{broken');
      expect(jointKpi(root, now, res).retiredHostSelections).toBeNull();
    });
  });
  test('counts non-fleet host dispatch decisions against the resource ledger', () => {
    withTempRoot((root, res, now) => {
      const file = resourceLedgerPath(root), events = join(root, 'loop-agents/fleet-conductor/events.jsonl');
      mkdirSync(dirname(file), { recursive: true }); mkdirSync(dirname(events), { recursive: true });
      const actor = (host: string, state: string) => ({ event: 'world-actor', at: new Date(now).toISOString(), by: 'GUARDIAN', actor: { id: `host:${host}`, kind: 'host', mode: 'owner', host, registered: true, meta: { registryState: state } } });
      writeFileSync(file, [actor('old', 'retired'), actor('gone', 'removed'), actor('live', 'active')].map(row => JSON.stringify(row)).join('\n') + '\n');
      writeFileSync(events, '');
      recordHostDispatch('one@old', 'pregate', { stateRoot: root, nowMs: now });
      recordHostDispatch('gone', 'test-shard', { stateRoot: root, nowMs: now });
      recordHostDispatch('live', 'review', { stateRoot: root, nowMs: now });
      expect(jointKpi(root, now, res)).toMatchObject({ retiredHostSelections: 2, retiredHostSelectionsTarget: 0 });
      writeFileSync(hostDispatchLedgerPath(root), '{broken\n');
      expect(jointKpi(root, now, res).retiredHostSelections).toBeNull();
      rmSync(hostDispatchLedgerPath(root));
      expect(jointKpi(root, now, res).retiredHostSelections).toBeNull();
    });
  });
  test('broken world ledger line stays unmeasured (null), never 0', () => {
    withTempRoot((root, res, now) => {
      const offer = loadSpotPolicy(undefined, root).offers.find(o => o.market === 'spot')!;
      putJson(join(res, 'spot-workers', 'fleet.json'), {
        workers: [{ ...offer, offerId: offer.id, host: 'spot-1', state: 'ready', launchedAt: new Date(now - 3600_000).toISOString(), stateAt: new Date(now - 3000_000).toISOString(), hourlyUsd: 0.25 }],
        preemptions: [], lastLaunchAt: null,
      }, now);
      putJson(join(res, 'spot-workers', 'facts.json'), { at: new Date(now).toISOString(), load: { 'spot-1': 0 }, desk: {}, leases: [], monthSpendUsd: 0 }, now);
      putJson(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), { goals: {}, batches: {} }, now);
      const ledgerFile = resourceLedgerPath(root);
      mkdirSync(dirname(ledgerFile), { recursive: true });
      writeFileSync(ledgerFile, '{"event":"world-actor"\n');

      const k = jointKpi(root, now, res);
      expect(k.unjustifiedOnDemandHours).toBeNull();
      expect(k.retiredHostSelectionCount).toBeNull();
      expect(k.retiredHostSelectionTarget).toBe(0);
    });
  });

  test('counts host-selection decisions choosing retired or removed hosts in resource ledger with target 0', () => {
    withTempRoot((root, res, now) => {
      const at = (m: number) => new Date(now - m * 60_000).toISOString();
      const ledgerFile = resourceLedgerPath(root);
      mkdirSync(dirname(ledgerFile), { recursive: true });
      const events = [
        // Active host -> retire -> restore -> active
        { event: 'world-actor', at: at(60), by: 'GUARDIAN', actor: { id: 'host:host-live', kind: 'host', mode: 'owner', registered: true, host: 'host-live', declaredState: 'live', meta: { registryState: 'active' } } },
        // Decision before retirement does not count
        { event: 'res-decision', at: at(55), row: { source: 'guardian', action: 'pregate', host: 'host-live', decision: 'allow', rule: 'ok', policyVersion: 'v1' } },
        // Mark host-ret retired, host-rem removed, host-restored retired then active
        { event: 'world-actor', at: at(50), by: 'GUARDIAN', actor: { id: 'host:host-ret', kind: 'host', mode: 'owner', registered: true, host: 'host-ret', declaredState: 'off', meta: { registryState: 'retired' } } },
        { event: 'world-actor', at: at(50), by: 'GUARDIAN', actor: { id: 'vm:vm-rem', kind: 'vm', mode: 'owner', registered: true, host: 'vm-rem', declaredState: 'off', meta: { registryState: 'removed' } } },
        { event: 'world-actor', at: at(50), by: 'GUARDIAN', actor: { id: 'host:host-restored', kind: 'host', mode: 'owner', registered: true, host: 'host-restored', declaredState: 'off', meta: { registryState: 'retired' } } },
        { event: 'world-actor', at: at(45), by: 'GUARDIAN', actor: { id: 'host:host-restored', kind: 'host', mode: 'owner', registered: true, host: 'host-restored', declaredState: 'live', meta: { registryState: 'active' } } },
        // Denied / non-selection decisions on retired/removed hosts do NOT count
        { event: 'res-decision', at: at(40), row: { source: 'guardian', action: 'pregate', host: 'host-ret', decision: 'deny', rule: 'retired', policyVersion: 'v1' } },
        { event: 'res-decision', at: at(39), row: { source: 'guardian', action: 'vm-stop', host: 'vm-rem', decision: 'allow', rule: 'stop', policyVersion: 'v1' } },
        { event: 'lease.denied', at: at(38), leaseId: 'l-deny', requestId: 'r-deny', kind: 'host', host: 'host-ret', runId: 'run-1', consumer: 'test', reasonCode: 'invalid-request', alternatives: [] },
        // Active / restored host selections do NOT count
        { event: 'alloc.grant', at: at(35), id: 'a-live', resource: { type: 'host', host: 'host-live', cpuSlots: 1 }, expiresAt: at(-30), mode: 'granted', reason: 'ok', alerts: [] },
        { event: 'lease.granted', at: at(34), leaseId: 'l-restored', kind: 'host', host: 'host-restored', runId: 'run-1', consumer: 'test', expiresAt: at(-30) },
        // Selections choosing retired or removed hosts DO count (4 decisions)
        { event: 'res-decision', at: at(30), row: { source: 'guardian', action: 'pregate', host: 'host-ret', decision: 'allow', rule: 'oops', policyVersion: 'v1' } },
        { event: 'alloc.grant', at: at(25), id: 'a-rem', resource: { type: 'host', host: 'vm-rem', cpuSlots: 1 }, expiresAt: at(-30), mode: 'granted', reason: 'oops', alerts: [] },
        { event: 'lease.granted', at: at(20), leaseId: 'l-ret', kind: 'host', host: 'host-ret', runId: 'run-2', consumer: 'test', expiresAt: at(-30) },
        { event: 'guardian-host-lease-admitted', at: at(15), leaseId: 'l-rem', host: 'vm-rem', runId: 'run-3', consumer: 'test' },
      ];
      writeFileSync(ledgerFile, events.map(e => JSON.stringify(e)).join('\n') + '\n');

      const k = jointKpi(root, now, res);
      expect(k.retiredHostSelectionCount).toBe(4);
      expect(k.retiredHostSelectionTarget).toBe(0);
      expect(k.retiredHostSelectionHosts).toEqual(['host-ret', 'vm-rem']);
      expect(formatJointKpi(k)).toContain('retired host selections: 4 (target 0)');
    });
  });

  test('missing resource ledger leaves retiredHostSelectionCount unmeasured (null)', () => {
    withTempRoot((root, res, now) => {
      const k = jointKpi(root, now, res);
      expect(k.retiredHostSelectionCount).toBeNull();
      expect(k.retiredHostSelectionTarget).toBe(0);
    });
  });

  test('termination-noticed ready spot counts as parking, not active or idleOverLimitCount', () => {
    withTempRoot((root, res, now) => {
      const offer = loadSpotPolicy(undefined, root).offers.find(o => o.market === 'spot')!;
      const ago = (m: number) => new Date(now - m * 60_000).toISOString();
      putJson(join(res, 'spot-workers', 'fleet.json'), {
        workers: [{
          ...offer, offerId: offer.id, host: 'spot-notice', state: 'ready',
          launchedAt: ago(120), stateAt: ago(110), idleSince: ago(45), hourlyUsd: 0.25,
          notice: { source: 'aws-imds', noticeAt: ago(1), goneBy: new Date(now + 60_000).toISOString() },
        }],
        preemptions: [], lastLaunchAt: null,
      }, now);
      putJson(join(res, 'spot-workers', 'facts.json'), { at: new Date(now).toISOString(), load: { 'spot-notice': 0 }, desk: {}, leases: [], monthSpendUsd: 0 }, now);
      putJson(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), { goals: {}, batches: {} }, now);

      const k = jointKpi(root, now, res);
      expect(k.parkingSpots).toBe(1);
      expect(k.activeSpots).toBe(0);
      expect(k.idleOverLimitCount).toBe(0);

      publishJointAlarms(root, k);
      publishJointAlarms(root, k);
      const disk = JSON.parse(readFileSync(join(root, 'fleet-spot-kpi', 'status.json'), 'utf8')) as { parkingSpots: number };
      expect(disk.parkingSpots).toBe(1);
    });
  });
});
