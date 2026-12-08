import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as scene0 } from './booth-strings-broken.js';
const root = join(import.meta.dir, '../../../..');
for (const [slug, id, scenarios] of [['booth-strings-broken', 'BOOTH-STRINGS-BROKEN', scene0] as const]) {
  test(`${id} scene and shard`, async () => {
    expect(readFileSync(join(root, `src/ux-sim/worlds/packs/desktop/${slug}.yaml`), 'utf8')).toContain(`id: ${id}`);
    const expected = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/desktop/${slug}.json`), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(expected.entries[`desktop/${id}`]?.expect).toBe('green');
    const events: unknown[] = [];
    const result = await scenarios[0]!.run({ recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0);
  });
}
