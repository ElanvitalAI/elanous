import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkMainTypes, mainTypesLog, mainTypesPath } from '../../../land-graph/train/main-types.js';
import { simWorldScenarios as readinessScenarios } from './goal-main-types-46a45e23a75c-proof.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-46A45E23A75C-REST-REMAINING',
  title: 'Unmeasured full type checks stay unmeasured and readiness repair stays intact',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'unmeasured');
    let calls = 0;
    const io = {
      lands: () => [],
      check: async () => { calls++; return undefined; },
      clock: () => new Date('2026-12-24T00:00:00.000Z'),
    };
    assert.equal(await checkMainTypes(root, 'synthetic-main', io), 'unmeasured');
    assert.equal(await checkMainTypes(root, 'synthetic-main', io), 'skipped');
    assert.equal(calls, 1);
    assert.equal(existsSync(mainTypesPath(root)), false);
    const rows = readFileSync(mainTypesLog(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].verdict, 'unmeasured');
    const readiness = readinessScenarios[0];
    if (!readiness) throw new Error('Existing readiness scene missing');
    assert.deepEqual(await readiness.run(ctx), { ok: true });
    ctx.recorder.event('full-check-unmeasured', { calls, verdict: rows[0].verdict });
    return { ok: true };
  },
}];
