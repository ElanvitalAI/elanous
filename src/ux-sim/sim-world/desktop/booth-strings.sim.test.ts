import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as scene0 } from './booth-strings.js';
import { simWorldScenarios as scene1 } from './booth-strings-broken.js';
import { simWorldScenarios as scene2 } from './booth-strings-event.js';
const root = join(import.meta.dir, '../../../..');
for (const [slug, id, scenarios] of [['booth-strings', 'BOOTH-STRINGS-KO', scene0] as const, ['booth-strings-broken', 'BOOTH-STRINGS-BROKEN', scene1] as const, ['booth-strings-event', 'BOOTH-STRINGS-EVENT', scene2] as const]) {
  test(`${id} scene and shard`, async () => {
    const pack = Bun.YAML.parse(readFileSync(join(root, `src/ux-sim/worlds/packs/desktop/${slug}.yaml`), 'utf8'));
    expect(pack).toEqual({ schema: 1, world: 'desktop', scenarios: [{ id, module: `src/ux-sim/sim-world/desktop/${slug}.ts` }] });
    const expected = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/desktop/${slug}.json`), 'utf8')) as { schema: number; entries: Record<string, { expect: string; reason: string; greenSince: string }> };
    expect(expected.schema).toBe(1);
    expect(Object.keys(expected.entries)).toEqual([`desktop/${id}`]);
    expect(expected.entries[`desktop/${id}`]).toEqual({ expect: 'green', reason: expect.any(String), greenSince: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(expected.entries[`desktop/${id}`]!.reason.trim()).not.toBe('');
    const events: unknown[] = [];
    const result = await scenarios[0]!.run({ recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0);
  });
}
