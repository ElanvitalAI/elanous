import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './booth-photo-editor-panel.js';

const root = join(import.meta.dir, '../../../..');
test('three real editor scenes match the desktop shards and run for three seeds', async () => {
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/booth-photo-editor-panel.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/booth-photo-editor-panel.json'), 'utf8'));
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([
    'BOOTH-PHOTO-EDITOR-PANEL', 'BOOTH-PHOTO-EDITOR-PANEL-EDGES', 'BOOTH-PHOTO-EDITOR-PANEL-EVENT',
  ]);
  for (const scene of simWorldScenarios) {
    expect(pack).toContain(`id: ${scene.id}`);
    expect(expected.entries[`desktop/${scene.id}`]?.expect).toBe('green');
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const result = await scene.run({
        seed, universeRoot: root, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
      } as never);
      expect(result).toEqual({ ok: true });
      expect(events.length).toBeGreaterThan(0);
    }
  }
});

test('viewport-bounded dialog keeps the button rows outside the scrolling tools', () => {
  const html = readFileSync(join(root, 'apps/desktop/src/booth-studio/booth-studio.html'), 'utf8');
  expect(html).toContain('<dialog id="photo-editor"></dialog>');
  expect(html).toContain('width: min(1120px, calc(100vw - 32px)); height: min(810px, calc(100dvh - 32px))');
  expect(html).toContain('grid-template-rows: auto minmax(0, 1fr) auto');
  expect(html).toContain('.photo-editor-tools { min-height: 0; overflow: auto;');
  expect(html).toContain('.photo-editor-actions { display: flex; flex-wrap: wrap;');
});
