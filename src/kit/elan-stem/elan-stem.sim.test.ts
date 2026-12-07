import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../../ux-sim/sim-world/land/hsc-pool.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

const expected = JSON.parse(readFileSync(new URL('../../ux-sim/worlds/expect/land/hsc-pool.json', import.meta.url), 'utf8')) as { entries: Record<string, { expect: string }> };

for (const scene of simWorldScenarios) {
  test(`land/${scene.id} — ${scene.title}`, async () => {
    expect(expected.entries[`land/${scene.id}`]?.expect).toBe('green');
    const root = mkdtempSync(join(tmpdir(), 'hsc-pool-'));
    try {
      const ctx = { universeRoot: root, recorder: { step: () => undefined, event: () => undefined } } as unknown as SimWorldScenarioContext;
      expect(await scene.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
