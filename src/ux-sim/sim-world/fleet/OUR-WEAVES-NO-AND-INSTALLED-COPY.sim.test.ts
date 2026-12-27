import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './our-weaves-no-and-installed-copy.js';

test('fleet/OUR-WEAVES-NO-AND-INSTALLED-COPY passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/our-weaves-no-and-installed-copy.yaml'), 'utf8'))
    .toContain('id: OUR-WEAVES-NO-AND-INSTALLED-COPY');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/our-weaves-no-and-installed-copy.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(doc.entries?.['fleet/OUR-WEAVES-NO-AND-INSTALLED-COPY']?.expect).toBe('green');

  for (const seed of [0, 1, 23]) {
    const universeRoot = mkdtempSync(join(realpathSync(tmpdir()), 'weaves-no-installed-'));
    try {
      const ctx = {
        world: 'fleet', scenarioId: 'OUR-WEAVES-NO-AND-INSTALLED-COPY', seed, engine: 'graph', universeRoot,
        random: () => 0.5, device: () => { throw new Error('no device'); },
        readProduct: (relativePath: string) => readFileSync(join(root, relativePath), 'utf8'),
        recorder: { event: () => {} },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
}, 120_000);
