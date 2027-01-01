// Synthetic judge tick through the real v3 listing door: the caller-supplied clock
// must reach listedRow, including its stale and unreadable KPI handling.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { listedAgents } from '../../../loop-agent/v3/listed.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-42D2284B542CB0AA7383-PROOF',
  title: 'Agent listing uses the supplied clock for synthetic KPI ticks',
  async run(ctx) {
    const cardsRoot = join(ctx.universeRoot, 'cards');
    const stateRoot = join(ctx.universeRoot, 'state');
    cpSync(join(REPO, 'graphs/loop-agents/judge-butler'), join(cardsRoot, 'judge-butler'), { recursive: true });
    const home = join(stateRoot, 'loop-agents/judge-butler');
    mkdirSync(home, { recursive: true });
    const tick = join(home, 'last-tick.json');
    writeFileSync(tick, JSON.stringify({ at: '2026-11-28T10:20:18.663Z', kpi: { greensLastHour: 12, frozenHands: 0, liveWaitCells: 0 } }));
    const read = (nowMs: number) => {
      const result = listedAgents({ cardsRoot, stateRoot, skip: new Set(), nowMs });
      const row = result.agents.find(a => a.id === 'judge-butler');
      const kpi = row?.kpis.find(k => k.name === 'greens_per_hour');
      return { errors: result.errors, count: result.agents.length, lastTickAt: row?.lastTickAt ?? null, value: kpi?.value ?? null, ok: kpi?.ok ?? null, line: kpi?.line ?? null };
    };
    const fresh = read(Date.parse('2026-11-28T10:25:00.000Z'));
    const repeat = read(Date.parse('2026-11-28T10:25:00.000Z'));
    const stale = read(Date.parse('2026-11-28T12:25:00.000Z'));
    rmSync(tick);
    const missing = read(Date.parse('2026-11-28T10:25:00.000Z'));
    ctx.recorder.event('listed.synthetic-tick', { fresh, repeat, stale, missing });
    const expectedFresh = { errors: [], count: 1, lastTickAt: '2026-11-28T10:20:18.663Z', value: 12, ok: true, line: 'greens_per_hour 12 /h (목표 ≥ 10) 충족' };
    const expectedStale = { errors: [], count: 1, lastTickAt: '2026-11-28T10:20:18.663Z', value: null, ok: null, line: 'greens_per_hour ? /h (목표 ≥ 10) 모름 (stale 125m)' };
    const expectedMissing = { errors: [], count: 1, lastTickAt: null, value: null, ok: null, line: 'greens_per_hour ? /h (목표 ≥ 10) 모름' };
    for (const [name, actual, expected] of [['fresh', fresh, expectedFresh], ['repeat', repeat, expectedFresh], ['stale', stale, expectedStale], ['missing', missing, expectedMissing]] as const) {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: name, diff: `${name}: ${JSON.stringify(actual)} expected ${JSON.stringify(expected)}` };
    }
    return { ok: true };
  },
}];
