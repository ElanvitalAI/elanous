import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneRegisteredIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './JUDGE-SIGNS-BEFORE-IT-READS.js';

test('ready cells, timely and late scene readings, and a failed reader', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-signs-before-reads-'));
  try {
    const scene = simWorldScenarios[0]!;
    expect(sceneRegisteredIn('judge', scene.id)).toBe(true);
    const results = [];
    for (const seed of [1, 2]) {
      const seedRoot = join(root, String(seed));
      mkdirSync(seedRoot);
      results.push(await scene.run({ universeRoot: seedRoot, engine: 'legacy', seed, world: 'judge', scenarioId: scene.id,
        recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0]));
    }
    expect(results).toEqual([{ ok: true }, { ok: true }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('the real scene records all ready signatures and the arriving receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-signs-record-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot: root, engine: 'legacy', seed: 3, world: 'judge', scenarioId: scene.id,
      recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as unknown as Parameters<typeof scene.run>[0]);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'judge-signs-before-reads', data: expect.objectContaining({
      signed: 60, receipt: expect.objectContaining({ arrived: ['RECEIPT-ARRIVES'] }),
    }) });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('the signing window is independent of wall-clock drift', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-signs-wall-clock-'));
  const originalNow = Date.now;
  try {
    Date.now = () => originalNow() + 10_000;
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot: root, engine: 'legacy', seed: 4, world: 'judge', scenarioId: scene.id,
      recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0]);
    expect(result).toEqual({ ok: true });
  } finally {
    Date.now = originalNow;
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test('slow-reader overlap is repeatable when scenes run together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-signs-overlap-'));
  try {
    const scene = simWorldScenarios[0]!;
    const results = await Promise.all([1, 2].map(seed => {
      const seedRoot = join(root, String(seed));
      mkdirSync(seedRoot);
      return scene.run({ universeRoot: seedRoot, engine: 'legacy', seed,
        world: 'judge', scenarioId: scene.id, recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0]);
    }));
    expect(results).toEqual([{ ok: true }, { ok: true }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('slow readers release after starting without re-reading ready cells', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-signs-release-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot: root, engine: 'legacy', seed: 5, world: 'judge', scenarioId: scene.id,
      recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as unknown as Parameters<typeof scene.run>[0]);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'judge-signs-before-reads', data: expect.objectContaining({ signed: 60, asked: 9 }) });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
