import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './desktop-data-el-ids-2.js';
import type { SimWorldScenario } from '../types.js';

test('scene pack and expectation register the real desktop ID scene as green', () => {
  const root = join(import.meta.dir, '../../../..');
  const pack = parseYaml(readFileSync(join(root, 'src/ux-sim/worlds/packs/desktop/desktop-data-el-ids-2.yaml'), 'utf8'));
  const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/desktop/desktop-data-el-ids-2.json'), 'utf8'));
  expect(pack).toEqual({ schema: 1, world: 'desktop', scenarios: [{ id: 'DESKTOP-DATA-EL-IDS-2', module: 'src/ux-sim/sim-world/desktop/desktop-data-el-ids-2.ts' }] });
  expect(expectations.entries['desktop/DESKTOP-DATA-EL-IDS-2'].expect).toBe('green');
});

test('desktop ID scene validates the real entry and preserves non-desktop behavior', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'desktop-ids-2-'));
  try {
    const events: unknown[] = [];
    const recorder = { event: (_kind: string, data: unknown) => events.push(data) };
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder } as unknown as Parameters<SimWorldScenario['run']>[0]);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([{ observed: {
      valid: true,
      invalid: ['board.frames[0].layers[0]: invalid dataEl'],
      missing: [{ kind: 'missing', path: 'frames[layout].layers[0]' }],
      web: [],
      rejection: 'cannot save invalid design board layout: board.frames[0].layers[0]: invalid dataEl',
      absent: true,
      saved: true,
      reloaded: 'side.right',
    }, expected: {
      valid: true,
      invalid: ['board.frames[0].layers[0]: invalid dataEl'],
      missing: [{ kind: 'missing', path: 'frames[layout].layers[0]' }],
      web: [],
      rejection: 'cannot save invalid design board layout: board.frames[0].layers[0]: invalid dataEl',
      absent: true,
      saved: true,
      reloaded: 'side.right',
    } }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
