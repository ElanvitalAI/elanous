import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as promise } from './promise-kept-scene-write-land-kpi-target-from-targets.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-6F627776A3',
  title: 'Info-tier refusal KPI does not break the promise-kept scene',
  async run(ctx) {
    const card = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/train-manager/agent.yaml'), 'utf8'));
    const kpi = card.kpis.find((row: { name: string }) => row.name === 'land_refusal_top1_cleared_1h');
    if (kpi?.tier !== 'info') return simWorldFailure(`tier=${kpi?.tier}`, 'expected main info tier');
    const result = await promise[0]!.run(ctx);
    if (!result.ok) return simWorldFailure(JSON.stringify(result.errors), 'promise-kept scene rejected info tier');
    const kinds = result.events.map(e => e.kind);
    for (const kind of ['existing-scene', 'lands-per-hour-target', 'refusal-kpi', 'counterfactual-red', 'restoration']) {
      if (!kinds.includes(kind)) return simWorldFailure(JSON.stringify(kinds), `missing preserved check: ${kind}`);
    }
    ctx.recorder.event('info-tier-accepted', { tier: kpi.tier, kinds });
    return { ok: true };
  },
}];
