// MEMORY-WRITE-SOURCE-REQUIRED (MEMORY-CONTRACT §7② · Mem0 ADD/UPDATE/DELETE/NOOP) —
// runs memory/MX2-SOURCELESS-NOOP, memory/MX2-WITH-SOURCE-ADD, and memory/MC2-RESAVE-NOOP
// across both engines (legacy · graph) × seeds 1–5, verifies worlds/expect/memory.json flips
// MX2-SOURCELESS-NOOP to green, and verifies both seat and global memory stores enforce
// sourceEventId on `crown-*` directive candidates (0 files written, missing-source refusal).
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MemoryWriteRefusedError } from '../../../memory-triage/write-gate.js';
import { listMemories, saveMemory } from '../../../memory.js';
import { saveSeatMemory } from '../../../seat-memory/seat-memory.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './contract-scenarios.js';

setDefaultTimeout(60_000); // 출처: graphs/policies/sim-at-land.yaml (5 seeds x 2 engines)

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('worlds/expect/memory.json promotes memory/MX2-SOURCELESS-NOOP to green', () => {
  const expectPath = resolve(import.meta.dir, '../../worlds/expect/memory.json');
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries: Record<string, { expect: string; greenSince?: string; redReason?: string }>;
  };
  const row = table.entries['memory/MX2-SOURCELESS-NOOP'];
  expect(row?.expect).toBe('green');
  expect(row?.greenSince).toBe('MEMORY-WRITE-SOURCE-REQUIRED');
  expect(row?.redReason).toBeUndefined();
});

test('MX2-SOURCELESS-NOOP, MX2-WITH-SOURCE-ADD, and MC2-RESAVE-NOOP · seeds 1–5 × legacy/graph all green', async () => {
  for (const id of ['MX2-SOURCELESS-NOOP', 'MX2-WITH-SOURCE-ADD', 'MC2-RESAVE-NOOP'] as const) {
    const scene = simWorldScenarios.find((s) => s.id === id);
    expect(scene).toBeDefined();
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const universeRoot = mkdtempSync(join(tmpdir(), `sim-mx2-${id}-${engine}-${seed}-`));
        dirs.push(universeRoot);
        const ctx = {
          world: 'memory',
          scenarioId: id,
          seed,
          engine,
          universeRoot,
          recorder: { event: () => {} },
          random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
          device: () => { throw new Error('no device'); },
        } as unknown as SimWorldScenarioContext;
        const result = await scene!.run(ctx);
        out.push(
          `${engine}:${seed}:${result.ok ? 'ok' : `${(result as { reason?: string }).reason} ${(result as { diff?: string }).diff}`}`,
        );
      }
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  }
});

test('both seat store and global store refuse sourceless crown-* candidates (NOOP, 0 files) and accept sourced ones (ADD)', () => {
  const root = mkdtempSync(join(tmpdir(), 'mx2-seat-global-'));
  dirs.push(root);
  const seatDir = join(root, 'seats', 'OP');
  const globalDir = join(root, 'global');

  const refusedSeat = saveSeatMemory(
    { name: 'crown-1201-mk-infra-only', description: 'sourceless', type: 'feedback', body: 'MK infra only' },
    seatDir,
    'OP',
    { origin: 'unlabelled' },
  );
  expect(refusedSeat.ok).toBe(false);
  if (!refusedSeat.ok) expect(refusedSeat.code).toBe('missing-source');
  expect(readdirSync(seatDir).filter((f) => f.startsWith('crown-'))).toEqual([]);

  const whitespaceRefused = saveSeatMemory(
    { name: 'crown-1201-mk-blank-source', description: 'blank', type: 'feedback', body: 'MK blank' },
    seatDir,
    'OP',
    { origin: 'unlabelled', meta: { kind: '교정', scope: 'seat', sourceEventId: '   ', reason: 'blank' } },
  );
  expect(whitespaceRefused.ok).toBe(false);
  if (!whitespaceRefused.ok) expect(whitespaceRefused.code).toBe('missing-source');

  const addedSeat = saveSeatMemory(
    { name: 'crown-1201-mk-docs-only', description: 'sourced', type: 'feedback', body: 'MK docs only' },
    seatDir,
    'OP',
    { origin: 'decision-bus', meta: { kind: '교정', scope: 'seat', sourceEventId: 'decision:D-20261201-01', reason: 'CEO directive' } },
  );
  expect(addedSeat.ok).toBe(true);
  expect(readdirSync(seatDir).filter((f) => f.startsWith('crown-'))).toEqual(['crown-1201-mk-docs-only.md']);

  expect(() => saveMemory(
    { type: 'feedback', name: 'crown-1201-global-sourceless', description: 'no source', body: 'global directive' },
    globalDir,
    { origin: 'unlabelled' },
  )).toThrow(MemoryWriteRefusedError);
  expect(listMemories({}, globalDir)).toEqual([]);

  const addedGlobal = saveMemory(
    { type: 'feedback', name: 'crown-1201-global-sourced', description: 'with source', body: 'global directive' },
    globalDir,
    { origin: 'decision-bus', meta: { kind: '교정', scope: 'global', sourceEventId: 'decision:D-20261201-02', reason: 'CEO directive' } },
  );
  expect(addedGlobal.name).toBe('crown-1201-global-sourced');
  expect(listMemories({}, globalDir)).toHaveLength(1);
});
