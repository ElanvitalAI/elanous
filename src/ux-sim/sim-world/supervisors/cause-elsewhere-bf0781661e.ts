// CAUSE-ELSEWHERE-BF0781661E — the existing test and shipped refusal scene agree on primary.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { simWorldScenarios as landScenarios } from './land-kpi-target-from-targets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-BF0781661E',
  title: 'The refusal test follows the shipped primary policy',
  async run(ctx) {
    const card = parse(readFileSync(resolve(root, 'graphs/loop-agents/train-manager/agent.yaml'), 'utf8')) as {
      kpis: Array<{ name: string; tier: string }>;
    };
    const tier = card.kpis.find(kpi => kpi.name === 'land_refusal_top1_cleared_1h')?.tier;
    if (tier !== 'primary') return simWorldFailure(`refusal KPI tier was ${String(tier)}, expected primary`, 'shipped policy changed');

    const test = readFileSync(resolve(import.meta.dir, 'land-kpi-target-from-targets.sim.test.ts'), 'utf8');
    if (!test.includes("original.replace('name: land_refusal_top1_cleared_1h, tier: primary', 'name: land_refusal_top1_cleared_1h, tier: info')")) {
      return simWorldFailure('the test no longer mutates primary to info for its failure path', 'test mutation changed');
    }
    if (!test.includes("expect(JSON.stringify(failed)).toContain('land_refusal_top1_cleared_1h tier=info (expected primary)')") ||
        !test.includes('expect(rerun.ok, JSON.stringify(rerun)).toBe(true)')) {
      return simWorldFailure('the failure or same-process rerun assertion is missing', 'test checks changed');
    }
    const result = await landScenarios[0]!.run(ctx);
    if (!result.ok) return simWorldFailure(JSON.stringify(result), 'existing shipped scene failed');
    ctx.recorder.event('refusal-policy', { tier, existingScene: 'LAND-KPI-TARGET-FROM-TARGETS' });
    return { ok: true };
  },
}];
