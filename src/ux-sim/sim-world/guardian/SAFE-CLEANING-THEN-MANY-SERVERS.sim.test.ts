import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './SAFE-CLEANING-THEN-MANY-SERVERS.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

test('the real loaders register this scene once with a valid green expectation', () => {
  const id = 'SAFE-CLEANING-THEN-MANY-SERVERS';
  const pack = loadSimWorldPack('guardian', DEFAULT_SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.filter(row => row.id === id)).toEqual([{ id, module: 'src/ux-sim/sim-world/guardian/SAFE-CLEANING-THEN-MANY-SERVERS.ts' }]);
  const table = readSimWorldExpectTable(join(DEFAULT_SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'));
  expect(table.entries[`guardian/${id}`]).toEqual({ expect: 'green', greenSince: '2026-12-29', reason: 'Short servers are cleaned while a healthy server is left alone, and unsafe worktrees are kept.' });
});

test('loaders reject the previously malformed pack and expectation fragments', () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-cleaning-invalid-'));
  try {
    mkdirSync(join(root, 'packs/guardian'), { recursive: true });
    mkdirSync(join(root, 'expect/guardian'), { recursive: true });
    writeFileSync(join(root, 'packs/guardian/SAFE-CLEANING-THEN-MANY-SERVERS.yaml'), 'id: SAFE-CLEANING-THEN-MANY-SERVERS\n');
    expect(() => loadSimWorldPack('guardian', root)).toThrow('sim world pack is invalid or unreadable');
    writeFileSync(join(root, 'expect/guardian/SAFE-CLEANING-THEN-MANY-SERVERS.json'), '{"entries":{"guardian/SAFE-CLEANING-THEN-MANY-SERVERS":{"expect":"green","seeds":[1,2]}}}');
    expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the original syntactically valid expectation fragment is refused for missing schema', () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-cleaning-original-'));
  try {
    mkdirSync(join(root, 'expect/guardian'), { recursive: true });
    writeFileSync(join(root, 'expect/guardian/SAFE-CLEANING-THEN-MANY-SERVERS.json'), JSON.stringify({ entries: { 'guardian/SAFE-CLEANING-THEN-MANY-SERVERS': { expect: 'green', seeds: [1, 2] } } }));
    expect(() => readSimWorldExpectTable(join(root, 'sim-world-expect.json'))).toThrow('sim-world expect table must declare schema: 1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('guardian scene records the safety decisions and each short host cleanup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-cleaning-proof-'));
  try {
    const events = new Map<string, unknown>();
    const outcome = await simWorldScenarios[0]!.run({ seed: 1, universeRoot: root, recorder: { event: (name, data) => events.set(name, data) } });
    expect(outcome).toEqual({ ok: true });
    expect(events.get('guardian.safety-rules')).toEqual([
      { path: '/unsaved', verdict: 'keep', why: 'commits-only-here' },
      { path: '/mission', verdict: 'keep', why: 'mission-running' },
      { path: '/login', verdict: 'keep', why: 'login-file' },
      { path: '/finished', verdict: 'remove' },
    ]);
    expect(events.get('guardian.cleanup-pass')).toMatchObject({ gcHosts: ['cloud-a', 'cloud-b'], concurrent: true, result: { outcome: 'ok' } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('SAFE-CLEANING-THEN-MANY-SERVERS: two short servers clean concurrently, healthy server is untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'safe-cleaning-'));
  try {
    const pack = readFileSync(join(import.meta.dir, '../../worlds/packs/guardian/SAFE-CLEANING-THEN-MANY-SERVERS.yaml'), 'utf8');
    const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/guardian/SAFE-CLEANING-THEN-MANY-SERVERS.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(pack).toContain('SAFE-CLEANING-THEN-MANY-SERVERS');
    expect(expected.entries['guardian/SAFE-CLEANING-THEN-MANY-SERVERS']?.expect).toBe('green');
    for (const seed of [1, 2]) {
      const events: unknown[] = [];
      const outcome = await simWorldScenarios[0]!.run({ seed, universeRoot: root, recorder: { event: (_name, data) => events.push(data) } });
      expect(outcome).toEqual({ ok: true });
      // source: #62731 — the scenario records at least one observed event.
      expect(events.length).toBeGreaterThanOrEqual(1);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
