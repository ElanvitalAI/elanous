import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-rtcu-layer-order-api-dom-a11y-pixel-proof.js';

test('layer decisions survive the real store for every record/replay step and missing target', async () => {
  const scene = simWorldScenarios[0]!;
  const stem = 'goal-rtcu-layer-order-api-dom-a11y-pixel-proof';
  const packs = join(import.meta.dir, '../../worlds');
  expect(readFileSync(join(packs, 'packs/supervisors', stem + '.yaml'), 'utf8')).toContain(`id: ${scene.id}`);
  expect(JSON.parse(readFileSync(join(packs, 'expect/supervisors', stem + '.json'), 'utf8'))
    .entries[`supervisors/${scene.id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'rtcu-layers-'));
  const events: unknown[] = [];
  try {
    const result = await scene.run({ universeRoot: root, scenarioId: scene.id, seed: 1,
      recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toHaveLength(4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
