// HQ-LOAD-ESSENTIAL-VS-ANYWHERE: simulation contract for HQ load classification and 24-hour census window.
import { describe, expect, test } from 'bun:test';
import { liveHqLoadPolicy } from '../../hq/load-policy.js';
import { recordHqLoad, type HqLoadReceipt } from '../../hq/load-receipt.js';
import { eligibility, PURPOSE_ROLE, ROUTE_PURPOSES } from '../resource-facts/route.js';
import type { HostFact } from '../resource-facts/types.js';

const COORDINATORS = [
  'dsp', 'brd', 'steward-mail', 'train-manager', 'guardian', 'run-doctor',
  'judge-butler', 'review-loop', 'release-rocket', 'rail-canary', 'admin', 'memory-steward',
] as const;

function hqCoordinatorProcessTable(): string {
  const lines = ['eln hq arbiter'];
  for (const [idx, agent] of COORDINATORS.entries()) {
    lines.push(
      `bun src/els/holder-main.ts --state-root /var/lib/elanous --pane p${idx} -- bun bin/elanous.mjs loop view ${agent} --state-root /var/lib/elanous`,
      `bun bin/elanous.mjs loop view ${agent} --state-root /var/lib/elanous`,
    );
  }
  return lines.join('\n');
}

describe('HQ load essential vs anywhere contract', () => {
  test('policy keeps interactive coordinator loop-view essential and excludes all worker purposes from HQ', () => {
    const policy = liveHqLoadPolicy();
    expect(policy).not.toBeNull();
    expect(policy!.essential).toContain('loop-view');
    expect(policy!.anywhere).not.toContain('loop-view');

    const worker: HostFact = {
      host: 'synthetic-worker',
      hq: false,
      roles: Object.values(PURPOSE_ROLE),
      health: 'healthy',
      priority: 1,
      ncpu: 4,
      paid: false,
      paidApproved: false,
      note: null,
      source: 'ledger',
    };
    const hq: HostFact = { ...worker, host: 'synthetic-hq', hq: true, priority: 0 };

    for (const purpose of ROUTE_PURPOSES) {
      expect(policy!.anywhere).toContain(purpose);
      expect(eligibility(hq, purpose, null).ok).toBe(false);
      expect(eligibility(worker, purpose, null).ok).toBe(true);
    }
  });

  test('24-hour HQ census stays healthy with coordinator holder-main loop-view panes and resets on genuine anywhere workloads', () => {
    const policy = liveHqLoadPolicy()!;
    const start = Date.UTC(2026, 11, 8, 5, 48);
    const minute = 60_000;
    const day = 24 * 60 * minute;
    const baseSample = {
      host: 'synthetic-hq',
      at: start,
      load1: 0.603 * 32,
      ncpu: 32,
      processTable: hqCoordinatorProcessTable(),
    };

    let receipt: HqLoadReceipt | undefined;
    for (let elapsed = 0; elapsed <= day; elapsed += minute) {
      receipt = recordHqLoad(policy, { ...baseSample, at: start + elapsed }, receipt);
      if (elapsed < day) expect(receipt.done).toBe(false);
    }

    expect(receipt).toMatchObject({
      host: 'synthetic-hq',
      anywhereProcesses: 0,
      workloads: [],
      healthySince: start,
      done: true,
    });
    expect(receipt!.ratio).toBeCloseTo(0.603, 3);

    const nextAt = receipt!.at + minute;
    for (const cmd of [
      'python3 pregate.py 44188',
      'eln self gate',
      '/usr/local/bin/tsc --noEmit',
      'bun test src/hq/load-receipt.ts',
      'eln ta-launch --host synthetic-worker',
      'eln worker spawn --seat HAND-1',
      'pr review 44188',
      'burst-worker --job 1',
    ]) {
      const broken = recordHqLoad(policy, { ...baseSample, at: nextAt, processTable: cmd }, receipt);
      expect(broken.anywhereProcesses).toBe(1);
      expect(broken.healthySince).toBeNull();
      expect(broken.done).toBe(false);
    }
  });
});
