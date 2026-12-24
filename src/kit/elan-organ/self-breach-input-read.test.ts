import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selfBreachTick } from './self-breach-act.js';

test('a failed lever input read never authorizes a blind pull', () => {
  const root = mkdtempSync(join(tmpdir(), 'breach-input-'));
  let calls = 0;
  try {
    const result = selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date('2026-12-23T12:00:00Z'),
      flow: { kpi: 'train_throughput', value: 1, target: 30, dir: 'at_least', front: 'land' },
      levers: { 'land-repair-lane': { inputKey() { throw new Error('read failed'); }, pull() { calls++; return { ok: true, why: 'woken' }; } } } });
    expect(calls).toBe(0);
    expect(result.pulled).toHaveLength(0);
    expect(result.skipped.some(x => x.why.includes('input read failed'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
