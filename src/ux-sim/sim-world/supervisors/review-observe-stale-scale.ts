// REVIEW-OBSERVE-STALE-SCALE: partial evidence for listed KPI freshness.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { listedRow } from '../../../loop-agent/v3/listed.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-OBSERVE-STALE-SCALE', title: 'Review scale observations expire',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'loop-agents', 'review-loop');
    mkdirSync(home, { recursive: true });
    const c = lintAgentDir('graphs/loop-agents/review-loop', { triggersDir: 'graphs/triggers' }).compiled;
    if (!c) return { ok: false, reason: 'review agent unavailable', diff: 'review agent did not compile' };
    const now = Date.parse('2026-12-14T18:36:00Z');
    const read = (at: string) => {
      writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ at, successRatio: 0 }));
      return listedRow(c, ctx.universeRoot, 'OP', now).kpis.find(k => k.name === 'review_capsule_success_ratio');
    };
    const stale = read('2026-12-06T18:36:00Z');
    const fresh = read('2026-12-14T18:36:00Z');
    ctx.recorder.event('review-scale.kpi', { stale, fresh });
    if (!stale || stale.value !== null || stale.ok !== null || !stale.line.includes('11520m') || !fresh || fresh.value !== 0 || fresh.ok !== false)
      return { ok: false, reason: 'listed scale freshness mismatch', diff: JSON.stringify({ stale, fresh }) };
    return { ok: true };
  },
}];
