import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/ops/hq-load-top3-repeat.js';
import { createSimWorldRecorder } from '../ux-sim/sim-world/recorder.js';
import { runHqLoadTop3Repeat, type HqLoadTop3Sample } from './load-top3-repeat.js';

const before: readonly HqLoadTop3Sample[] = [
  { cause: 'a', cpu: 40, load15: 30 },
  { cause: 'b', cpu: 25, load15: 22 },
  { cause: 'c', cpu: 19, load15: 19 },
  { cause: 'd', cpu: 1, load15: 1 },
];
const after: readonly HqLoadTop3Sample[] = [
  { cause: 'a', cpu: 10, load15: 8 },
  { cause: 'b', cpu: 9, load15: 7 },
  { cause: 'c', cpu: 20, load15: 12 },
];

test('top 3 repairs pass when cpu or load15 is at or under 18', () => {
  const ledger = runHqLoadTop3Repeat({ before, after });
  expect(ledger.repairs.map(r => r.cause)).toEqual(['a', 'b', 'c']);
  expect(ledger.repairs.every(r => r.pass)).toBe(true);
  expect(ledger.pass).toBe(true);
  expect(ledger.repairs[2]!.before.load15).toBe(19);
  expect(ledger.repairs[2]!.after.load15).toBe(12);
});

test('an unreadable cause is not PASS', () => {
  const ledger = runHqLoadTop3Repeat({ before, after, unreadable: ['b'] });
  expect(ledger.pass).toBe(false);
  expect(ledger.repairs.find(r => r.cause === 'b')?.unreadable).toBe(true);
});

for (const [cpu, load15] of [[NaN, Infinity], [NaN, 1], [1, -Infinity]] as const) {
  test(`unreadable before (${cpu}, ${load15}) cannot be displaced by three valid repairs`, () => {
    const ledger = runHqLoadTop3Repeat({
      before: [...before.slice(0, 3), { cause: 'd', cpu, load15 }],
      after: [...after, { cause: 'd', cpu: 1, load15: 1 }],
    });
    expect(ledger.pass).toBe(false);
    expect(ledger.repairs.find(r => r.cause === 'd')).toMatchObject({ unreadable: true, pass: false });
  });
}

test('repeated scene runs preserve the universe ledger and exclude failed appends', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hq-load-'));
  try {
    const scene = simWorldScenarios[0]!;
    const opts = { world: 'ops', scenario: scene.id, seed: 1, engine: 'legacy' } as const;
    let event;
    const run = () => scene.run({
      ...opts, scenarioId: scene.id, universeRoot: root, random: () => 0,
      device() { throw new Error('unexpected device'); },
      readProduct() { throw new Error('unexpected product read'); },
      recorder: { ...createSimWorldRecorder({ ...opts, dir: root }), event(_, data) { event = data; } },
    });
    expect((await run()).ok).toBe(true);
    expect(event).toMatchObject({ writeFailPass: false, writeFailMarked: true, writeErrorCode: 'EISDIR' });
    const path = 'seat-state/evidence/hq-load/top3-repeat.jsonl';
    const ledger = join(root, path);
    const first = readFileSync(ledger, 'utf8');
    const rows = first.trim().split('\n').map(line => JSON.parse(line));
    expect(rows.map(row => row.pass)).toEqual([true, false, false, true, false, false]);

    expect((await run()).ok).toBe(true);
    expect(readFileSync(ledger, 'utf8')).toBe(first + first);
    expect(readdirSync(root, { recursive: true, withFileTypes: true }).filter(d => d.isFile()).map(d => d.name))
      .toEqual(['top3-repeat.jsonl']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a repair still over 18 on both cpu and load15 is not PASS', () => {
  const over = after.map(s => s.cause === 'a' ? { ...s, cpu: 30, load15: 22 } : s);
  const ledger = runHqLoadTop3Repeat({ before, after: over });
  expect(ledger.pass).toBe(false);
  expect(ledger.repairs.find(r => r.cause === 'a')?.pass).toBe(false);
});
