import { readFileSync } from 'node:fs';
import { parseCapacityPolicy, planScale, type ScaleState } from '../../../kit/gate-desk/capacity.js';
import { parseJobKinds, type Job } from '../../../kit/gate-desk/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MAIN = 'a'.repeat(40);

/** The numbers of that night's lane: 2,054 background checks and 18 landing checks. */
function need(background: number, landing: number) {
  const text = readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8');
  const kinds = parseJobKinds(text), now = Date.parse('2026-12-29T14:36:20Z'), at = new Date(now - 25 * 60_000).toISOString();
  const job = (kind: string, n: number): Job => ({ schema: 1, key: `${kind}-${n}`, kind, by: 'sim', status: 'queued', attempt: 1, params: { pr: String(n + 1), head: MAIN, main: MAIN }, submittedAt: at, queuedAt: at, updatedAt: at });
  const over = { overSince: now - 60 * 60_000, emptySince: null };
  const state: ScaleState = { lanes: { 'cheap-check': over, 'cheap-check:cheap-check': over, 'cheap-check:main-suite': over } };
  const plan = planScale({ jobs: [...Array.from({ length: background }, (_, n) => job('main-suite', n)), ...Array.from({ length: landing }, (_, n) => job('cheap-check', n))],
    kinds, policy: parseCapacityPolicy(text), room: { 'cheap-check': 8 }, hostRoom: { 'cheap-check': 8 }, capRoom: { 'cheap-check': 40 }, rows: [], state, nowMs: now });
  const lane = plan.lanes.find(l => l.lane === 'cheap-check' && !l.jobKind)!;
  return { queued: lane.queued, required: lane.requiredSlots, background: lane.backgroundWaiting ?? 0, asked: plan.requests.map(r => r.slots) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BACKGROUND-CHECKS-STAY-FEW',
  title: 'Checks nobody waits for never count as a need for servers',
  async run(ctx) {
    const alone = need(0, 18), flood = need(2054, 18), only = need(2054, 0);
    ctx.recorder.event('gate-desk.background', { alone, flood, only });
    // The landing checks still ask for exactly what they ask for alone, and the waiting ones are said.
    const same = alone.queued === 18 && alone.asked.length === 1 && flood.queued === 18 && flood.required === alone.required
      && JSON.stringify(flood.asked) === JSON.stringify(alone.asked) && flood.background === 2054 && only.asked.length === 0 && only.background === 2054;
    return same ? { ok: true } : simWorldFailure(JSON.stringify({ alone, flood, only }), 'background checks and the need for servers');
  },
}];
