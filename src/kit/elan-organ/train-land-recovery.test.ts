import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { selfBreachTick } from './self-breach-act.js';

const flow = { kpi: 'train_throughput', dir: 'at_least' as const, value: 4, target: 30, front: 'land' as const };
test('a land-front empty repair lane permits an authorized order pin, but not a blind fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-recovery-'));
  const calls: string[] = [];
  try {
    const result = selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date('2026-12-23T12:00:00Z'), flow,
      levers: {
        'land-order-pin': { pull() { calls.push('pin'); return { ok: true, why: 'ordered' }; } },
        'land-repair-lane': { pull() { calls.push('repair'); return { ok: false, why: 'nothing for the repair lane — churn heads in the hour: excluded 0' }; } },
        'land-stack-rebind': { pull() { calls.push('rebind'); return { ok: true, why: 'rebound' }; } },
      } });
    expect(calls).toEqual(['repair', 'pin']);
    expect(result.pulled.map(x => x.lever)).toEqual(['land-order-pin']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('land-front fallback is blocked by unknown failures, absent authority, and a settling repair', () => {
  for (const mode of ['unknown', 'authority', 'settling'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'land-recovery-guard-'));
    const calls: string[] = [];
    try {
      const levers = {
        'land-order-pin': { pull() { calls.push('pin'); return { ok: true, why: 'ordered' }; } },
        'land-repair-lane': { pull() { calls.push('repair'); return mode === 'settling' ? { ok: true, why: 'woken' } : { ok: false, why: mode === 'unknown' ? 'read failed' : 'nothing for the repair lane — churn heads in the hour: none' }; } },
      };
      const args = { stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date('2026-12-23T12:00:00Z'), flow, levers };
      const first = selfBreachTick(mode === 'authority' ? { ...args, authority: (_o, id) => id === 'land-repair' ? { owner: 'TRAIN-MANAGER', perHourMax: 10 } : null } : args);
      if (mode === 'settling') selfBreachTick({ ...args, now: new Date('2026-12-23T12:01:00Z') });
      expect(calls).toEqual(['repair']);
      expect(first.pulled.some(x => x.lever === 'land-order-pin')).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('an empty repair plan stays refused across hours until its measured inputs change', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-recovery-memory-'));
  let key = 'empty', calls = 0;
  try {
    const levers = { 'land-repair-lane': { holdEmptyWhileUnchanged: true, inputKey: () => key,
      pull() { calls++; return { ok: false, why: 'nothing for the repair lane — churn heads in the hour: none' }; } } };
    const tick = (hour: number) => selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date(Date.UTC(2026, 11, 23, hour)), flow, levers });
    tick(12);
    const repeat = tick(14);
    expect(calls).toBe(1);
    expect(repeat.skipped.some(x => x.why.includes('inputs unchanged'))).toBe(true);
    key = 'new candidate'; tick(15);
    expect(calls).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
