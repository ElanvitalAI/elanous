import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { listedAgents } from '../../../loop-agent/v3/listed.js';
import type { SimWorldScenario } from '../types.js';

// This scene checks the clock injection introduced by #57081. It does not claim
// to cover other FU requirements, whose original contract was unavailable.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-33D15BB353D8BDDEDCF2-PROOF',
  title: 'Listed supervisors retain fresh readings at expiry and mark older or broken readings unknown',
  async run(ctx) {
    const cardsRoot = join(ctx.universeRoot, 'cards');
    const stateRoot = join(ctx.universeRoot, 'state');
    mkdirSync(cardsRoot, { recursive: true });
    cpSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/judge-butler'), join(cardsRoot, 'judge-butler'), { recursive: true });
    const home = join(stateRoot, 'loop-agents', 'judge-butler');
    mkdirSync(home, { recursive: true });
    const tick = join(home, 'last-tick.json');
    writeFileSync(tick, JSON.stringify({ at: '2026-11-28T10:00:00.000Z', frozenHands: 1, kpi: { greensLastHour: 12, liveWaitCells: 0 } }));
    const read = (nowMs: number) => {
      const result = listedAgents({ cardsRoot, stateRoot, skip: new Set(), nowMs });
      const agent = result.agents.find(a => a.id === 'judge-butler');
      const kpi = agent?.kpis.find(k => k.name === 'greens_per_hour');
      return { errors: result.errors, value: kpi?.value ?? null, ok: kpi?.ok ?? null, lastTickAt: agent?.lastTickAt ?? null };
    };
    const fresh = read(Date.parse('2026-11-28T10:30:00Z'));
    const boundary = read(Date.parse('2026-11-28T11:00:00Z'));
    const expired = read(Date.parse('2026-11-28T11:00:01Z'));
    writeFileSync(tick, '{broken');
    const broken = read(Date.parse('2026-11-28T10:30:00Z'));
    const got = { fresh, boundary, expired, broken };
    const want = {
      fresh: { errors: [], value: 12, ok: true, lastTickAt: '2026-11-28T10:00:00.000Z' },
      boundary: { errors: [], value: 12, ok: true, lastTickAt: '2026-11-28T10:00:00.000Z' },
      expired: { errors: [], value: null, ok: null, lastTickAt: '2026-11-28T10:00:00.000Z' },
      broken: { errors: [], value: null, ok: null, lastTickAt: null },
    };
    ctx.recorder.event('listed-clock', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true }
      : { ok: false, reason: 'listed clock or unknown reading mismatch', diff: JSON.stringify({ got, want }) };
  },
}];
