import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './mail-file-is-read.js';
import type { SimWorldScenarioContext } from '../types.js';

test('scene pack and expectation register the shipped mail scenario', () => {
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/desktop/mail-file-is-read.json', 'utf8'));
  expect(expected.schema).toBe(1);
  expect(expected.entries['desktop/MAIL-FILE-IS-READ']).toMatchObject({ expect: 'green', greenSince: 'MAIL-FILE-IS-READ scene' });
  const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/desktop/mail-file-is-read.yaml', 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'desktop', scenarios: [{ id: 'MAIL-FILE-IS-READ', module: 'src/ux-sim/sim-world/desktop/mail-file-is-read.ts' }] });
});

for (const seed of [1, 2, 3]) {
  test(`saved mail chat path, seed ${seed}`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'mail-scene-'));
    try {
      const ctx: SimWorldScenarioContext = {
        seed, universeRoot, world: 'desktop', engine: 'legacy', scenarioId: 'MAIL-FILE-IS-READ',
        readProduct: (path) => readFileSync(path, 'utf8'), random: () => 0.5,
        device: () => { throw new Error('No device registered'); },
        recorder: {
          event() {}, step() {}, seam() {}, onNodeEntry() {}, onProgress() {}, nodeLifecycle() {},
          wrapSeams: (seams) => seams, wrapClaimStore: (store) => store,
          finalize: () => ({ ok: true, dir: universeRoot }),
        },
      };
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  });
}
