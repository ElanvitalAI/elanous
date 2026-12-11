// CLOUD-INVENTORY-RECONCILE — the daily VM cost table: one row per inventory provider, unmeasured = unknown (never 0).
import { describe, expect, test } from 'bun:test';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { renderDailyVmCostReport } from './cloud-cost-report.js';

const schema = loadHostTagSchema();
const inv = schema.reconcile.inventory!;

describe('renderDailyVmCostReport', () => {
  test('prices billing VMs per provider from the policy and marks an unmeasured provider unknown', () => {
    const rep = renderDailyVmCostReport({
      at: '2026-12-11T01:00:00.000Z',
      providers: inv.providers,
      instances: [
        { provider: 'aws', id: 'i-1', name: 'a1', state: 'running' },
        { provider: 'aws', id: 'i-2', name: 'a2', state: 'stopped' },
        { provider: 'aws', id: 'i-3', name: 'a3', state: 'terminated' },
        { provider: 'gcp', id: 'g-1', name: 'g1', state: 'RUNNING' },
      ],
      measured: ['aws', 'azure', 'runpod'],
      presentStates: schema.reconcile.presentStates,
      usdPerDay: { aws: 4, default: 3 },
    });
    expect(rep.rows).toEqual([
      { provider: 'aws', measured: true, vms: 2, running: 1, usdPerDay: 8 },
      { provider: 'gcp', measured: false, vms: null, running: null, usdPerDay: null },
      { provider: 'azure', measured: true, vms: 0, running: 0, usdPerDay: 0 },
      { provider: 'runpod', measured: true, vms: 0, running: 0, usdPerDay: 0 },
    ]);
    expect(rep.totalUsdPerDay).toBe(8);
    expect(rep.complete).toBe(false);
    expect(rep.text).toContain('gcp · unmeasured');
    expect(rep.text).toContain('incomplete');
  });

  test('a fully measured census is complete and uses the default rate for an unlisted provider', () => {
    const rep = renderDailyVmCostReport({
      at: '2026-12-11T01:00:00.000Z',
      providers: ['runpod'],
      instances: [{ provider: 'runpod', id: 'r-1', name: 'r1', state: 'running' }],
      measured: ['runpod'],
      presentStates: schema.reconcile.presentStates,
      usdPerDay: { aws: 4, default: 3 },
    });
    expect(rep.rows).toEqual([{ provider: 'runpod', measured: true, vms: 1, running: 1, usdPerDay: 3 }]);
    expect(rep.complete).toBe(true);
    expect(rep.text).not.toContain('incomplete');
  });
});
