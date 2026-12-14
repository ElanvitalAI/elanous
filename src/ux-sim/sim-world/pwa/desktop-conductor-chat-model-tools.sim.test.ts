import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-conductor-chat-model-tools.js';
import { loadSimWorldPack, runSimWorldPackInProcess } from '../kernel.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import packShard from '../../worlds/packs/pwa/desktop-conductor-chat-model-tools.yaml';
import expectShard from '../../worlds/expect/pwa/desktop-conductor-chat-model-tools.json';

const worlds = join(process.cwd(), 'src/ux-sim/worlds');
const id = 'DESKTOP-CONDUCTOR-CHAT-MODEL-TOOLS';

test('the pwa shard is loaded with its green expectation', () => {
  const entry = { id, module: 'src/ux-sim/sim-world/pwa/desktop-conductor-chat-model-tools.ts' };
  const shard = Bun.YAML.parse(readFileSync(join(worlds, 'packs/pwa/desktop-conductor-chat-model-tools.yaml'), 'utf8'));
  expect(shard).toEqual({ schema: 1, world: 'pwa', scenarios: [entry] });
  expect(packShard).toEqual(shard);
  const pack = loadSimWorldPack('pwa', worlds);
  expect(pack.scenarios.filter((row) => row.id === id)).toEqual([entry]);
  const expectationShard = JSON.parse(readFileSync(join(worlds, 'expect/pwa/desktop-conductor-chat-model-tools.json'), 'utf8'));
  expect(expectationShard).toEqual(expectShard);
  expect(expectationShard.entries[`pwa/${id}`]?.expect).toBe('green');
  const table = readSimWorldExpectTable(join(worlds, 'sim-world-expect.json'));
  expect(table.entries[`pwa/${id}`]).toEqual(expectationShard.entries[`pwa/${id}`]);
  expect(simWorldScenarios.map((scene) => scene.id)).toContain(id);
});

test('the registered scene passes through the kernel for three seeds', async () => {
  const root = mkdtempSync(join(process.cwd(), '.conductor-kernel-'));
  try {
    for (const seed of [1, 2, 3]) {
      const { rows } = await runSimWorldPackInProcess({
        world: 'pwa', packRoot: worlds, expectFile: join(worlds, 'sim-world-expect.json'),
        expectBaseFile: null, only: id, engine: 'legacy', seed, runDir: join(root, String(seed)),
      });
      expect(rows.map(({ verdict, diffFirstLine }) => ({ verdict, diffFirstLine }))).toEqual([
        { verdict: 'pass', diffFirstLine: null },
      ]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
