import { expect, test, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { simWorldScenarios as original } from './studio-declared.js';
import { simWorldScenarios } from './promise-kept-studio-declared.js';
import { runSimWorlds } from '../kernel.js';

async function run(scene: typeof simWorldScenarios[number]) {
  const root = mkdtempSync(join(tmpdir(), 'studio-promise-test-'));
  try {
    return await scene.run({ universeRoot: root, recorder: { event() {} } } as never);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('both merged studio scenes pass through discovery and activation', async () => {
  expect(await run(simWorldScenarios[0]!)).toEqual({ ok: true });
});

test('registered promise scene passes its expected outcome', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'studio-promise-world-'));
  try {
    const result = await runSimWorlds({ worldId: 'desktop', only: 'PROMISE-KEPT-STUDIO-DECLARED', stateRoot, runId: 'promise', engine: 'legacy', seed: 1, isolate: 'inline', expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/promise-kept-studio-declared.json') });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 30_000);

test('registered promise scene passes for seeds 2 and 3', async () => {
  for (const seed of [2, 3]) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'studio-promise-seed-'));
    try {
      const result = await runSimWorlds({ worldId: 'desktop', only: 'PROMISE-KEPT-STUDIO-DECLARED', stateRoot, runId: `promise-${seed}`, engine: 'legacy', seed, isolate: 'inline', expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/promise-kept-studio-declared.json') });
      expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }
}, 30_000);

test('another studio cannot stand in for atelier with the missing pack', async () => {
  const list = PluginHost.prototype.listStudios;
  const spy = spyOn(PluginHost.prototype, 'listStudios').mockImplementation(function (this: PluginHost) {
    return list.call(this).map(studio => studio.id === 'atelier' && studio.missingPacks.includes('missing-pack') ? { ...studio, id: 'other-studio' } : studio);
  });
  try {
    const result = await run(original.find(scene => scene.id === 'STUDIO-DECLARED')!);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('unknown pack remains visible for atelier');
  } finally { spy.mockRestore(); }
});
