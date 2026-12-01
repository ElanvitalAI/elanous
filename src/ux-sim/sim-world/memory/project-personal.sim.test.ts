// MEMORY-AGENT-SCOPE-PROJECT-PERSONAL — runs memory/MV10-PROJECT-PERSONAL across both engines (legacy · graph)
// × seeds 1–5, verifies worlds/expect/memory.json is green, and checks seat-combination isolation + write/read failure paths.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveMemoryStore } from '../../../seat-memory/memory-store.js';
import { listSeatMemories, saveSeatMemory } from '../../../seat-memory/seat-memory.js';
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

test('worlds/expect/memory.json marks memory/MV10-PROJECT-PERSONAL green with no redReason', () => {
  const expectPath = resolve(import.meta.dir, '../../worlds/expect/memory.json');
  const table = JSON.parse(readFileSync(expectPath, 'utf8')) as {
    entries: Record<string, { expect: string; greenSince?: string; redReason?: string }>;
  };
  const row = table.entries['memory/MV10-PROJECT-PERSONAL'];
  expect(row?.expect).toBe('green');
  expect(row?.redReason).toBeUndefined();
});

test('MV10-PROJECT-PERSONAL · seeds 1–5 × legacy/graph green (isolation + write failure + read failure no-fallback)', async () => {
  const scene = simWorldScenarios.find((s) => s.id === 'MV10-PROJECT-PERSONAL');
  expect(scene).toBeDefined();
  const out: string[] = [];
  for (const engine of ['legacy', 'graph'] as const) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-mv10-pp-${engine}-${seed}-`));
      dirs.push(universeRoot);
      const ctx = {
        world: 'memory',
        scenarioId: 'MV10-PROJECT-PERSONAL',
        seed,
        engine,
        universeRoot,
        recorder: { event: () => {} },
        random: seeded(seed * 2 + (engine === 'graph' ? 1 : 0)),
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      const result = await scene!.run(ctx);
      out.push(`${engine}:${seed}:${result.ok ? 'ok' : `${(result as { reason?: string }).reason} ${(result as { diff?: string }).diff}`}`);
    }
  }
  expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
});

test('MV10-PROJECT-PERSONAL seat combinations: distinct seats on the same repo stay isolated', () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-mv10-seats-'));
  dirs.push(root);
  const repo = join(root, 'repo-shared');
  mkdirSync(join(repo, '.git'), { recursive: true });
  const base = join(root, 'mem');
  const opDir = resolveMemoryStore(repo, { baseRoot: base, env: { ELANOUS_TRACK: 'OP', ELANOUS_MEMORY_STORE_SCOPE: 'project-personal' } }).dir;
  const tcDir = resolveMemoryStore(repo, { baseRoot: base, env: { ELANOUS_TRACK: 'TC', ELANOUS_MEMORY_STORE_SCOPE: 'project-personal' } }).dir;
  const uxDir = resolveMemoryStore(repo, { baseRoot: base, env: { ELANOUS_TRACK: 'UX', ELANOUS_MEMORY_STORE_SCOPE: 'project-personal' } }).dir;
  expect(new Set([opDir, tcDir, uxDir]).size).toBe(3);
  const src = { origin: 'sim.mv10-seats', now: new Date('2026-12-01T00:00:00.000Z') };
  expect(saveSeatMemory({ name: 'style', description: 'op style', type: 'project', body: 'op-only' }, opDir, 'OP', src).ok).toBe(true);
  expect(saveSeatMemory({ name: 'style', description: 'tc style', type: 'project', body: 'tc-only' }, tcDir, 'TC', src).ok).toBe(true);
  expect(listSeatMemories(opDir).map(e => e.body)).toEqual(['op-only']);
  expect(listSeatMemories(tcDir).map(e => e.body)).toEqual(['tc-only']);
  expect(listSeatMemories(uxDir)).toEqual([]);
});
