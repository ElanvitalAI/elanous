import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './booth-lighting.js';

const root = join(import.meta.dir, '../../../..');
const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/booth-lighting.yaml'), 'utf8');
const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/booth-lighting.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
for (const scene of simWorldScenarios) {
  test(`${scene.id} runs against the real lighting module`, async () => {
    expect(pack).toContain(`id: ${scene.id}`);
    expect(expectations.entries[`desktop/${scene.id}`]?.expect).toBe('green');
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const outcome = await scene.run({ universeRoot: root, seed, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
      if (!outcome.ok) console.log(outcome.diff);
      expect(outcome).toEqual({ ok: true });
      expect(events.length).toBeGreaterThan(0);
    }
  });
}
