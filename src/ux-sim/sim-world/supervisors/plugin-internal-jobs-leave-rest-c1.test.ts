import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './plugin-internal-jobs-leave-rest-c1.js';

test('PLUGIN-INTERNAL-JOBS-LEAVE-REST-C1 runs the product list entry and all three jobs', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'plugin-internal-jobs-c1-'));
  try {
    expect(simWorldScenarios.map(scene => scene.id)).toEqual(['PLUGIN-INTERNAL-JOBS-LEAVE-REST-C1']);
    const events: Array<{ kind: string; data: unknown }> = [];
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      seed: 1,
      engine: 'graph',
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({
      kind: 'internal-jobs',
      data: { productEntry: 'plugin list', productList: ['ordinary-plugin'], pluginGap: 'done', proposals: 1, freezes: 1 },
    });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 180_000);
