import assert from 'node:assert/strict';
import { farmScheduler, type FarmEvent, type FarmPorts, type FarmReceipt } from '../../../office-qa/farm.js';
import type { SimWorldScenario } from '../types.js';
import { proveFarm } from './GOAL-OFFICE-QA-FARM-DAILY-PROOF.js';

export async function provePortFailure(failure: 'build' | 'clones', event: FarmEvent) {
  const committed: FarmReceipt[] = [];
  const calls: string[] = [];
  const secret = 'private remote failure';
  const ports: FarmPorts = {
    now: () => 100,
    async once(key, run) { calls.push('once:' + key); return run(); },
    async build() { calls.push('build'); if (failure === 'build') throw Error(secret); return 'build-1'; },
    async clones(n) { calls.push('clones:' + n); if (failure === 'clones') throw Error(secret); return []; },
    async refresh() { return 100; },
    async boot() {},
    async step() { return { verdict: 'pass', capture: 'capture' }; },
    async revert() {},
    async commit(receipt) { committed.push(receipt); },
  };
  const receipt = await farmScheduler(ports, { count: 3, maxAge: 100 })(event);
  assert.equal(committed.length, 1, 'one committed failure receipt');
  assert.deepEqual(receipt, committed[0]);
  assert.equal(receipt!.status, 'fail');
  assert.equal(receipt!.reason, failure === 'build' ? 'build-failed' : 'clones-failed');
  assert.equal(receipt!.build, failure === 'build' ? null : 'build-1');
  assert.deepEqual(receipt!.rows, []);
  assert.ok(!JSON.stringify(receipt).includes(secret));
  assert.deepEqual(calls.slice(1), failure === 'build' ? ['build'] : ['build', 'clones:3']);
  assert.equal(calls[0], event.kind === 'daily' ? `once:daily/${event.day}` : `once:landed/${event.pr}/${event.head}`);
}

export async function proveOrdinaryRuns() {
  for (const edge of ['PROOF', 'BOOT-LOSS'] as const) {
    const receipts = await proveFarm(edge);
    for (const [index, receipt] of receipts.entries()) {
      assert.equal(receipt.event.kind, index === 0 ? 'daily' : 'landed');
      assert.equal(receipt.build, 'fixture-build');
      assert.equal(receipt.status, edge === 'PROOF' ? 'pass' : 'fail');
      assert.equal(receipt.rows.length, 3);
      assert.equal(receipt.rows.filter(row => row.result === 'pass').length, edge === 'PROOF' ? 3 : 2);
      for (const row of receipt.rows.filter(row => row.result === 'pass')) {
        assert.deepEqual(Object.keys(row.captures), ['installer', 'onboarding', 'update']);
      }
      if (edge === 'BOOT-LOSS') {
        assert.equal(receipt.rows[0]!.reason, 'boot-failed');
        assert.equal(receipt.rows[0]!.recovery, 'reverted');
      }
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OFFICE-QA-FARM-DAILY-REPAIR',
  title: 'Daily and Windows landing commit sanitized port failures',
  async run(ctx) {
    await proveOrdinaryRuns();
    for (const event of [
      { kind: 'daily', day: '2026-12-22' } as const,
      { kind: 'landed', pr: 1, head: 'a'.repeat(40), paths: ['apps/desktop/src/main.ts'] } as const,
    ]) {
      for (const failure of ['build', 'clones'] as const) await provePortFailure(failure, event);
    }
    ctx.recorder.event('office-farm-port-failures', { seed: ctx.seed });
    return { ok: true };
  },
}];
