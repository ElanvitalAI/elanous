import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-518AFCB8851CDC224118-PROOF.js';

const root = join(import.meta.dir, '../../../..');
test('recovery proof runs the failing scene against recorded main and repaired code', async () => {
  const id = 'GOAL-FU-MAIN-518AFCB8851CDC224118-PROOF';
  const pack = readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(pack).toContain(`id: ${id}`);
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-518AFCB8851CDC224118-PROOF.ts');
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
  const events: unknown[] = [];
  expect(await simWorldScenarios[0]!.run({ recorder: { event: (_: string, data: unknown) => events.push(data) } } as never)).toEqual({ ok: true });
  expect(events).toEqual([{ baseline: '6ab4ea04ad1f86880145299e096e29909a34da22', before: '0 pass / 2 fail', after: '2 pass / 0 fail' }]);
}, 180_000);
