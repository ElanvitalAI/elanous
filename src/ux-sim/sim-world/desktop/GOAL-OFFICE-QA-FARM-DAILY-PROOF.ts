import assert from 'node:assert/strict';
import { farmScheduler, farmPolicy, type FarmPorts, type FarmReceipt } from '../../../office-qa/farm.js';
import type { SimWorldScenario } from '../types.js';

const cases = ['PROOF', 'BOOT-LOSS', 'STALE-BASE', 'MISSING-BUILD'] as const;
export async function proveFarm(edge: typeof cases[number], scheduler = farmScheduler) {
  const count = 3; // Contract: three parallel clones; independent of production policy.
  const handles = Array.from({ length: count }, (_, i) => `fixture-clone-${i}`);
  const receipts: FarmReceipt[] = [];
  const refreshed: string[] = [], reverted: string[] = [], calls: string[] = [];
  const pending = new Map<string, Promise<FarmReceipt>>();
  let boots = 0, atBoot = 0, allocations = 0;
  const now = Date.parse('2026-12-22T00:00:00Z');
  const ports: FarmPorts = {
    now: () => now,
    once(key, run) {
      if (!pending.has(key)) pending.set(key, run());
      return pending.get(key)!;
    },
    async build() { return edge === 'MISSING-BUILD' ? null : 'fixture-build'; },
    async clones(n) {
      allocations++;
      assert.equal(n, count);
      return handles.map(handle => ({ handle, arch: 'arm64' as const,
        baseAt: edge === 'STALE-BASE' ? now - farmPolicy().maxAge - 1 : now }));
    },
    async refresh(handle) { refreshed.push(handle); return now; },
    async boot(handle) {
      if (edge === 'STALE-BASE') assert.ok(refreshed.includes(handle), 'refresh before boot');
      boots++;
      await Promise.resolve();
      assert.equal(boots, allocations * count, 'all clones start before the first boot completes');
      atBoot = Math.max(atBoot, boots);
      if (edge === 'BOOT-LOSS' && handle === handles[0]) throw Error('fixture private error');
    },
    async step(handle, _build, stage) { calls.push(handle + '/' + stage); return { verdict: 'pass', capture: 'fixture-capture' }; },
    async revert(handle) { reverted.push(handle); },
    async commit(receipt) { receipts.push(receipt); },
  };
  const entry = scheduler(ports);
  const daily = { kind: 'daily' as const, day: '2026-12-22' };
  const [receipt, duplicate] = await Promise.all([entry(daily), entry(daily)]);
  assert.equal(receipt, duplicate);
  assert.equal(receipts.length, 1, 'one receipt per daily run');
  assert.equal(receipt!.reason, edge === 'MISSING-BUILD' ? 'build-missing' : 'complete');
  if (edge === 'MISSING-BUILD') {
    assert.equal(receipt!.status, 'skipped');
    assert.equal(allocations, 0);
    assert.equal(receipt!.rows.length, 0, 'missing build must not fabricate machine evidence');
  } else {
    assert.equal(atBoot, count, 'parallel clone boot');
    assert.equal(receipt!.rows.length, count, 'N machine rows');
    assert.equal(receipt!.status, edge === 'BOOT-LOSS' ? 'fail' : 'pass');
    const passed = receipt!.rows.filter(row => row.result === 'pass');
    assert.equal(passed.length, edge === 'BOOT-LOSS' ? count - 1 : count);
    for (const row of passed) {
      assert.deepEqual(Object.keys(row.captures), ['installer', 'onboarding', 'update']);
      assert.deepEqual(calls.filter(call => call.startsWith(row.host + '/')),
        ['installer', 'onboarding', 'update'].map(stage => row.host + '/' + stage));
      assert.equal(row.summary, '3 pass · 0 fail');
    }
    if (edge === 'BOOT-LOSS') {
      assert.equal(receipt!.rows[0]!.reason, 'boot-failed');
      assert.equal(receipt!.rows[0]!.recovery, 'reverted');
      assert.deepEqual(reverted, [handles[0]]);
    }
    assert.equal(refreshed.length, edge === 'STALE-BASE' ? count : 0);
  }
  assert.equal(await entry({ kind: 'landed', pr: 1, head: 'a'.repeat(40), paths: ['docs/fixture.md'] }), null);
  await entry({ kind: 'landed', pr: 1, head: 'a'.repeat(40), paths: ['apps/desktop/src/main.ts'] });
  assert.equal(receipts.length, 2, 'Windows landing enters scheduler');
  assert.ok(!JSON.stringify(receipts).includes('private error'));
  return receipts;
}
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(edge => ({
  id: edge === 'PROOF' ? 'GOAL-OFFICE-QA-FARM-DAILY-PROOF' : 'OFFICE-QA-FARM-' + edge,
  title: 'Office farm scheduler: ' + edge,
  async run(ctx) {
    const receipts = await proveFarm(edge);
    ctx.recorder.event('office-farm-receipts', { runs: receipts.length, edge });
    return { ok: true };
  },
}));
