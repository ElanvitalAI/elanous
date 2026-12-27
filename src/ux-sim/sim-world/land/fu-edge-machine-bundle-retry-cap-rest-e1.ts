// Preserve the complete original checks and the delivered operator-handoff checks.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runnerJournal } from '../../../land-graph/win-receipt-runner.js';
import { simWorldScenarios as original } from './machine-bundle-retry-cap.js';
import { simWorldScenarios as delivered } from './machine-bundle-retry-cap-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-MACHINE-BUNDLE-RETRY-CAP-REST-E1',
  title: 'Existing machine bundle retry checks remain intact',
  async run(ctx) {
    const originalRoot = join(ctx.universeRoot, 'original');
    const deliveredRoot = join(ctx.universeRoot, 'delivered');
    mkdirSync(originalRoot, { recursive: true });
    mkdirSync(deliveredRoot, { recursive: true });
    const originalScene = original.find(scene => scene.id === 'MACHINE-BUNDLE-RETRY-CAP');
    assert.ok(originalScene, 'original retry-cap scene must exist');
    const originalResult = await originalScene.run({ ...ctx, universeRoot: originalRoot });
    assert.deepEqual(originalResult, { ok: true }, 'all original retry-cap checks must pass');
    const rows = readFileSync(runnerJournal(originalRoot), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual([101, 102, 103].map(pr => rows.filter(row => row.pr === pr).map(row => row.attempt)), [[1, 2, 3], [1, 2, 3], [1, 2, 3]], 'synthetic Windows items retain the three-attempt cap');
    const deliveredScene = delivered.find(scene => scene.id === 'MACHINE-BUNDLE-RETRY-CAP-REST-REMAINING');
    assert.ok(deliveredScene, 'delivered handoff scene must exist');
    const deliveredResult = await deliveredScene.run({ ...ctx, universeRoot: deliveredRoot });
    assert.deepEqual(deliveredResult, { ok: true }, 'delivered retry handoff checks must pass');
    return { ok: true };
  },
}];
