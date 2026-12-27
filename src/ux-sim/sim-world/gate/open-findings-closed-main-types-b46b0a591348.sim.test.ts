import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './open-findings-closed-main-types-b46b0a591348.js';

setDefaultTimeout(1_800_000);
const id = 'OPEN-FINDINGS-CLOSED-MAIN-TYPES-B46B0A591348';
test('pack and expectations register the real scene', () => {
  const pack = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/gate/open-findings-closed-main-types-b46b0a591348.yaml'), 'utf8'));
  expect(pack.world).toBe('gate');
  expect(pack.scenarios).toEqual([{ id, module: 'src/ux-sim/sim-world/gate/open-findings-closed-main-types-b46b0a591348.ts' }]);
  const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/gate/open-findings-closed-main-types-b46b0a591348.json'), 'utf8'));
  expect(table.entries[`gate/${id}`].expect).toBe('green');
});
for (const seed of [1, 2]) test(`landed and follow-up proof, seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'open-findings-b46-'));
  try {
    const events: string[] = [];
    const recorder = createSimWorldRecorder({ dir: join(root, 'rec'), world: 'gate', scenario: id, seed, engine: 'legacy' });
    const result = await simWorldScenarios[0]!.run({ world: 'gate', scenarioId: id, seed, engine: 'legacy', universeRoot: root,
      recorder: { ...recorder, event: (name) => { events.push(name); } }, random: () => 0.5,
      device: () => { throw new Error('no devices'); }, readProduct: () => { throw new Error('unexpected read'); } });
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['proof.test', 'proof.test', 'proof.missing']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
