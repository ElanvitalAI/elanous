import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './fu-main-803f021ee34161fed23d-rest-open.js';

const root = join(import.meta.dir, '../../../..');
const id = 'FU-MAIN-803F021EE34161FED23D-REST-OPEN';

test('supervisors scene is registered, expected green, and exercises gate failure naming', async () => {
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/fu-main-803f021ee34161fed23d-rest-open.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/fu-main-803f021ee34161fed23d-rest-open.json'), 'utf8'));
  expect(pack).toContain(`id: ${id}`);
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
  const events: { name: string; pass: boolean }[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (_: string, data: { name: string; pass: boolean }) => events.push(data) } } as never);
  expect(result).toEqual({ ok: true });
  expect(events.map(e => e.name)).toEqual(['gate retries do not rerun implementation', 'failed gate stays failed and harvestable', 'single failure names cause owner and action', 'batch names the real failed outcome', 'naming twice does not duplicate the outcome', 'other deficits retain their existing classification', 'bare timeout stays unnamed']);
  expect(events.every(e => e.pass)).toBe(true);
});
