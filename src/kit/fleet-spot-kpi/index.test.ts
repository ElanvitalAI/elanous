import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { jointKpi, publishJointAlarms } from './index.js';
import { loadSpotPolicy } from '../../res-graphs/spot-workers.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';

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
