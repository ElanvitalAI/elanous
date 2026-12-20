// HANDS-POOL-DYNAMIC (대표 12-03 17:5x «리셋이 왜 되죠? 손 풀은 다이나믹하게 · 기존 풀을 승계») — sim scenes:
//   A rail installs a fresh build mid-run → DSP's pool is the persisted live pool (not the shipped YAML) and the hands keep cells.
//   A subscription runs out → its brains drop to 0 seats at the next GUARDIAN tick and the other subscriptions keep theirs.
//   No record yet (first boot) → the limits · a garbled record → the limits (never 0) · a lowered policy cap wins over the record.
import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { activePoolStatePath, computeActivePool, liveActivePool, readActivePoolRecord, refreshActivePool } from './active-pool-dynamic.js';
import { filterByActivePool, llmActivePool } from './llm-pack.js';

const SHIPPED = resolve(import.meta.dir, '../../../graphs/policies/llm');
const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
/** One install: a fresh copy of the shipped pack (what a rail puts on a host). */
const install = (): string => { const d = tmp('pool-install-'); cpSync(SHIPPED, d, { recursive: true });
  // Legacy fixed-cap installations still inherit their saved pool.
  const file = join(d, 'hands.yaml');
  writeFileSync(file, readFileSync(file, 'utf8').replace('paced: true', 'paced: false').replace('models: {}', 'models: { terra: 28, luna: 12, glm-flash: 2, glm: 2, grok: 4 }'));
  return d; };

const share = (table: Record<string, number | null>) => (provider: string): number | null => table[provider] ?? null;
// 출처: #42255 kit/resource-facts defaults caps.accountCap (대표 11-27 «codex team/third ~95%» — an account at/over it gets no new cells)
const ACCOUNT_CAP = 0.95;
const OPEN = share({ 'openai-codex': 0.03, glm: 0.2, grok: 0.15, openrouter: 0 });

describe('HANDS-POOL-DYNAMIC — the live pool is GUARDIAN state, the YAML is the limit', () => {
  test('shipped limits: caps cover the max seats · paid off · codex brains named', () => {
    const limits = llmActivePool(install())!;
    expect(limits.size).toBe(44);
    expect(Object.values(limits.models).reduce((a, n) => a + n, 0)).toBeGreaterThanOrEqual(limits.size);
    expect(limits.paid).toBe('off');
    expect(limits.models.terra).toBe(28);
    expect(limits.models.luna).toBe(12);
  });

  test('rail mid-run: a fresh install keeps the persisted pool (no reset to the shipped YAML) · hands stay eligible', () => {
    const state = tmp('pool-state-');
    const before = install();
    // GUARDIAN tick on build A: 20 hand panes up → size 20
    const t1 = refreshActivePool({ liveHands: 20, write: true, stateRoot: state, dir: before, usedShare: OPEN, cap: ACCOUNT_CAP, now: new Date('2026-12-03T08:20:00Z') });
    expect(t1.wrote).toBe(true);
    expect(t1.record!.size).toBe(20);
    // the 17:30 rail: a new install dir, the same shipped pack · DSP reads before GUARDIAN's next tick
    const after = install();
    const pool = liveActivePool({ stateRoot: state, dir: after })!;
    expect(pool.size).toBe(20);
    expect(pool.models.terra).toBe(28);
    // 18 idle codex eln tabs (terra · luna) across three hosts: the pool admits them (the old shipped 12 / terra 4 admitted 6)
    const hands = Array.from({ length: 18 }, (_, i) => ({ seat: `HAND-${String(i + 1).padStart(2, '0')}`, state: 'idle' as const,
      model: i % 3 === 0 ? 'gpt-6-luna' : 'gpt-6.1-terra', host: ['mbp', 'minih', 'gcp3'][i % 3]! }));
    const f = filterByActivePool(hands, {}, pool);
    expect(f.excluded).toEqual([]);
    expect(f.eligible.length).toBe(18);
    // the persisted record is untouched by the install
    expect(readActivePoolRecord(activePoolStatePath(state))!.at).toBe('2026-12-03T08:20:00.000Z');
  });

  test('subscription exhausted: codex out → terra · luna 0 at the next tick, the other subscriptions keep their seats', () => {
    const state = tmp('pool-state-');
    const dir = install();
    refreshActivePool({ liveHands: 27, write: true, stateRoot: state, dir, usedShare: OPEN, cap: ACCOUNT_CAP });
    expect(liveActivePool({ stateRoot: state, dir })!.models.terra).toBe(28);
    const out = refreshActivePool({ liveHands: 27, write: true, stateRoot: state, dir, usedShare: share({ 'openai-codex': 0.97, glm: 0.2, grok: 0.15 }), cap: ACCOUNT_CAP });
    const pool = liveActivePool({ stateRoot: state, dir })!;
    expect(pool.models.terra).toBe(0);
    expect(pool.models.luna).toBe(0);
    expect(pool.models.grok).toBe(4);
    expect(pool.models.glm).toBe(2);
    expect(out.record!.why.some(w => w.startsWith('terra 28→0 (openai-codex 97%'))).toBe(true);
    const f = filterByActivePool([
      { seat: 'HAND-08', state: 'idle', model: 'gpt-6.1-terra', host: 'mbp' },
      { seat: 'HAND-21', state: 'idle', model: 'grok-4.7', host: 'gcp3' },
    ], {}, pool);
    expect(f.eligible.map(h => h.seat)).toEqual(['HAND-21']);
    // codex back under the cap → the seats return at the following tick
    refreshActivePool({ liveHands: 27, write: true, stateRoot: state, dir, usedShare: OPEN, cap: ACCOUNT_CAP });
    expect(liveActivePool({ stateRoot: state, dir })!.models.terra).toBe(28);
  });

  test('first boot (no record) and a garbled record → the limits, never 0 · a lowered policy cap wins over the record', () => {
    const state = tmp('pool-state-');
    const dir = install();
    expect(liveActivePool({ stateRoot: state, dir })).toEqual(llmActivePool(dir));
    refreshActivePool({ liveHands: 27, write: true, stateRoot: state, dir, usedShare: OPEN, cap: ACCOUNT_CAP });
    writeFileSync(activePoolStatePath(state), '{not json');
    expect(liveActivePool({ stateRoot: state, dir })).toEqual(llmActivePool(dir));
    // policy lowers terra to 3 (a deliberate YAML edit) → the record (28) is clamped
    refreshActivePool({ liveHands: 27, write: true, stateRoot: state, dir, usedShare: OPEN, cap: ACCOUNT_CAP });
    const yaml = join(dir, 'hands.yaml');
    const text = readFileSync(yaml, 'utf8');
    // 출처: #42255 a deliberate policy edit below the shipped limits (terra 28 → 3 · max seats 44 → 19)
    writeFileSync(yaml, text.replace('models: { terra: 28,', 'models: { terra: 3,').replace('size: 44', 'size: 19'));
    const pool = liveActivePool({ stateRoot: state, dir })!;
    expect(pool.models.terra).toBe(3);
    expect(pool.size).toBe(19);
  });

  test('paid brains get 0 unless `paid: allow` · unknown usage is allowed (not exhausted)', () => {
    const limits = { ...llmActivePool(SHIPPED)!, models: { 'or-glm': 4, grok: 2 } };
    const off = computeActivePool(limits, { usedShare: () => null, cap: ACCOUNT_CAP, liveHands: null });
    expect(off.models).toEqual({ 'or-glm': 0, grok: 2 });
    expect(off.size).toBe(2);
    const allow = computeActivePool({ ...limits, paid: 'allow' }, { usedShare: () => null, cap: ACCOUNT_CAP, liveHands: null });
    expect(allow.models).toEqual({ 'or-glm': 4, grok: 2 });
  });
});
