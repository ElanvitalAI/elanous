import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PROMISE-KEPT-SPOT-WATCHER-REPORTS-ENDINGS.js';
import { run as parkScene } from './SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW.js';

for (const seed of [1, 2, 3]) test(`fleet/PROMISE-KEPT-SPOT-WATCHER-REPORTS-ENDINGS seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), `promise-spot-${seed}-`));
  try {
    const ctx = { world: 'fleet', scenarioId: 'PROMISE-KEPT-SPOT-WATCHER-REPORTS-ENDINGS', seed, engine: 'legacy', universeRoot,
      recorder: { event() {}, step() {} }, random: () => seed / 4 } as never;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('fleet/spot watcher result omits parked when no parking was requested', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'promise-spot-no-park-'));
  try {
    const result = await parkScene(join(universeRoot, 'park'), { tool: true });
    expect(result.parked).toBeUndefined();
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
