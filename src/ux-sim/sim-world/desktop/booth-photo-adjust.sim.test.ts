import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './booth-photo-adjust.js';
import { handlePhotoAdjustEvent } from '../../../../apps/desktop/src/booth-studio/photo-adjust.js';

test('event entry returns the centered panel crop', () => {
  const result = handlePhotoAdjustEvent({ type: 'booth.photo-adjust.requested', imagePx: { width: 4000, height: 3000 }, panelSizeM: { width: 2.9, height: 2.5 }, ops: [] });
  expect(result.ok && result.plan.crop).toEqual({ x: 260, y: 0, w: 3480, h: 3000 });
});
test('four scenes match their shards and run for three seeds', async () => {
  const root = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/booth-photo-adjust.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/booth-photo-adjust.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map(s => s.id)).toEqual(['BOOTH-PHOTO-ADJUST-PLAN', 'BOOTH-PHOTO-ADJUST-UNDO', 'BOOTH-PHOTO-ADJUST-REFUSE', 'BOOTH-PHOTO-ADJUST-EVENT']);
  for (const scene of simWorldScenarios) {
    expect(pack).toContain(`id: ${scene.id}`);
    expect(expected.entries[`desktop/${scene.id}`]?.expect).toBe('green');
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const result = await scene.run({ seed, universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
      expect(result).toEqual({ ok: true });
      expect(events.length).toBeGreaterThan(0);
    }
  }
});
