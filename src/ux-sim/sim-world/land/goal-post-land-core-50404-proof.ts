// The four existing supervisor proofs exercise the actual CEO tick with synthetic outside devices.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadMandate } from '../../../kit/op-mandate/index.js';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { simWorldScenarios as topLevel } from '../supervisors/COREFIX-50404-1.js';
import { simWorldScenarios as auxiliary } from '../supervisors/COREFIX-50404-2.js';
import { simWorldScenarios as decide } from '../supervisors/COREFIX-50404-3.js';
import { simWorldScenarios as failedRetry } from '../supervisors/COREFIX-50404-4.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50404-PROOF',
  title: 'CEO order retry and decision regressions through the real tick',
  async run(ctx) {
    // Each independently asserts the reported failure and its outcome through runCeoTick.
    for (const proof of [topLevel[0]!, auxiliary[0]!, decide[0]!, failedRetry[0]!]) {
      const result = await proof.run(ctx);
      assert.equal(result.ok, true, `${proof.id} failed`);
    }
    // Outside the failures, a healthy world should not invent an order or a retry.
    const root = mkdtempSync(join(ctx.universeRoot, 'healthy-'));
    const mandate = loadMandate();
    for (const file of mandate.inputs.guardian_diagnosis?.files ?? []) {
      const path = join(root, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '{}');
    }
    for (const file of Object.values(mandate.inputs.elan_reports?.elans ?? {})) {
      const path = join(root, 'loop-agents', file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, '{}');
    }
    const calls: string[][] = [];
    const row = await runCeoTick({ root, nowMs: Date.now(), version: '0.4.24', mandate,
      ports: { fedKpi: () => ({ landedPerHour: 100, aux: { greens: 100 } }), loadPerCpu: () => 0 },
      door: argv => { calls.push([...argv]); return { rc: 0, out: 'ok' }; } });
    assert.equal(row.unsent, undefined);
    assert.equal(row.resent, undefined);
    assert.equal(calls.filter(a => a[0] === 'msg' && a[1] === 'post').length, 0);
    ctx.recorder.event('post-land-core-50404.healthy', { orders: 0 });
    return { ok: true };
  },
}];
