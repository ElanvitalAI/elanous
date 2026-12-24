import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-B0F7EE3AD05108BA7C60-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('registered recovery scene runs both named checks', async () => {
  const id = 'GOAL-FU-MAIN-B0F7EE3AD05108BA7C60-PROOF';
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors', `${id}.yaml`), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-b0f7ee3ad05108ba7c60-proof.json'), 'utf8'));
  expect(pack).toContain(`id: ${id}`);
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext);
  expect(result).toEqual({ ok: true });
  expect(events).toHaveLength(2);
}, 240_000);
