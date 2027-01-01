// Proof of #57081: listedAgents forwards its supplied clock to the real freshness reader.
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { listedAgents } from '../../../loop-agent/v3/listed.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-1ECEF1594251F2711494-PROOF',
  title: 'Listed agent KPI freshness follows the supplied clock',
  async run(ctx) {
    const cardsRoot = join(ctx.universeRoot, 'cards');
    const stateRoot = join(ctx.universeRoot, 'state');
    cpSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/judge-butler'), join(cardsRoot, 'judge-butler'), { recursive: true });
    const home = join(stateRoot, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    const tick = join(home, 'last-tick.json');
    writeFileSync(tick, JSON.stringify({ at: '2026-11-28T10:20:00.000Z', frozenHands: 0, kpi: { greensLastHour: 12, liveWaitCells: 0 } }));
    const read = (nowMs: number) => {
      const result = listedAgents({ cardsRoot, stateRoot, skip: new Set(), nowMs });
      return { errors: result.errors, ids: result.agents.map(a => a.id), kpi: result.agents[0]?.kpis.find(k => k.name === 'greens_per_hour') ?? null };
    };
    const fresh = read(Date.parse('2026-11-28T11:20:00.000Z'));
    const stale = read(Date.parse('2026-11-28T11:21:00.000Z'));
    writeFileSync(tick, '{broken');
    const broken = read(Date.parse('2026-11-28T10:25:00.000Z'));
    ctx.recorder.event('listed-clock', { fresh, stale, broken });
    for (const [name, actual, value, ok, suffix] of [
      ['fresh-at-boundary', fresh, 12, true, '충족'],
      ['stale-after-boundary', stale, null, null, '(stale 61m)'],
      ['broken-source', broken, null, null, '모름'],
    ] as const) {
      if (JSON.stringify(actual.errors) !== '[]' || JSON.stringify(actual.ids) !== '["judge-butler"]' || actual.kpi?.value !== value || actual.kpi?.ok !== ok || !actual.kpi.line.endsWith(suffix)) {
        return simWorldFailure(name, JSON.stringify(actual));
      }
    }
    return { ok: true };
  },
}];
