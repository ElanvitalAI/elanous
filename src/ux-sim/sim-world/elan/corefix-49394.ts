// The real pulse entry persists its own self-check state; only readings and the clock are supplied by the scene.
import { join } from 'node:path';
import { runPulseElan } from '../../../kit/elan-resident/pulse.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49394', title: 'A new selected KPI gets a new breach interval',
  async run(ctx) {
    const start = Date.parse('2026-12-17T00:00:00Z');
    const problems: string[] = [];
    const hasViolation = (facts: readonly string[]) => facts.some(f => f.includes('엘란 자기 점검 위반'));
    async function series(part: string) {
      const root = join(ctx.universeRoot, `corefix-${part}`);
      const tick = (minute: number, a: number, b: number) => runPulseElan(
        { selfCheck: { afterMin: 30 }, brain: null },
        { agentId: 'test-agent', existence: 'test', brain: () => null },
        { agentId: 'test-agent', address: 'TEST', supervisor: 'OP', now: new Date(start + minute * 60_000),
          kpi: { name: 'first', target: 0, dir: 'at_most', unit: 'count' }, value: a,
          facts: [], facet: { listed: true, demand: a > 0 ? a : b, demandLine: 'contract', choices: [],
            ...(a === 0 && b > 0 ? { kpi: { name: 'second', value: b, target: 0, dir: 'at_most' as const } } : {}) },
          acted: {}, actions: [] }, root);
      const first = await tick(0, 1, 0);
      const aged = await tick(29, 1, 0);
      const switched = await tick(30, 0, 1);
      const oneMinute = await tick(31, 0, 1);
      const full = await tick(60, 0, 1);
      return { first, aged, switched, oneMinute, full };
    }
    const c = await series('C1');
    const cSeen = hasViolation(c.oneMinute.facts);
    if (cSeen) problems.push(`C1: second KPI at one minute expected no self-check violation, observed ${cSeen}`);
    const e = await series('E1');
    const eEarly = hasViolation(e.switched.facts); const eFull = hasViolation(e.full.facts);
    if (eEarly || !eFull) problems.push(`E1: second KPI expected violation at 0/30 minutes false/true, observed ${eEarly}/${eFull}`);
    const u = await series('U1');
    const uFirst = hasViolation(u.aged.facts); const uSecond = hasViolation(u.oneMinute.facts); const uFull = hasViolation(u.full.facts);
    if (uFirst || uSecond || !uFull) problems.push(`U1: real pulse tick expected violations at first 29 and second 1/30 minutes false/false/true, observed ${uFirst}/${uSecond}/${uFull}`);
    return problems.length ? { ok: false, diff: problems.join('\u2028') } : { ok: true };
  }
}];
