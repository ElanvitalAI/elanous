// ELAN-BODY-BRAIN-CENTRAL-SUPPLY-1 — origin/main baseline (no production changes).
// The real processing path is planLlm (`src/kit/tab-health/index.ts`). It plans one
// seat at a time: resume-llm, or a proposal to switch that seat's provider.
// Completion (C1) needs a central supply: every account and host saturated, the
// immune action and the supervisor tick still run on a reserved share, an exhausted
// account moves to another provider inside the same tick, and the billed path is 0.
// planLlm returns none of those. Out of condition: one healthy seat is not saturated,
// so main correctly returns no step.
import type { LlmEpisode, LlmStep, TabPolicy, TabVerdict } from '../../../kit/tab-health/index.js';
import { planLlm } from '../../../kit/tab-health/index.js';
import type { SimWorldScenario } from '../types.js';

export interface CentralSupplyBaseline {
  readonly cell: 'ELAN-BODY-BRAIN-CENTRAL-SUPPLY-1';
  readonly scopeStopIfProdRequired: '범위 밖';
  readonly seed: number;
  readonly saturatedSeats: number;
  readonly steps: readonly LlmStep[];
  readonly reservedShareKept: boolean;
  readonly switchedInsideTick: boolean;
  readonly billedPath: number;
  readonly c1Verdict: 'red' | 'green';
  readonly e1OutOfConditionUnchanged: boolean;
  readonly e1Verdict: 'green' | 'red';
  readonly baseline: 'RED' | 'GREEN';
}

const NOW = new Date('2026-12-10T05:00:00.000Z');
const POLICY: TabPolicy = {
  mailUnreadMin: 15,
  queueStuckMin: 15,
  noTurnMin: 30,
  sustainMin: 15,
  maxPerTick: 2,
  restartsBeforeIncident: 2,
  restartSettleMin: 5,
  llmResumePerTick: 8,
  llmResumeBackoffMin: 5,
  llmFailWindowMin: 30,
  llmFailMax: 3,
};

function sick(seat: string): TabVerdict {
  return {
    seat,
    reasons: ['llm-error'],
    working: false,
    session: null,
    pane: 'p1',
    cls: 'quota-exhausted',
  };
}

function episode(seat: string, now: number): LlmEpisode {
  return {
    seat,
    resumes: [25, 15, 5].map((min) => new Date(now - min * 60_000).toISOString()),
    proposed: false,
  };
}

export function probeCentralSupplyBaseline(seed: number): CentralSupplyBaseline {
  const now = NOW.getTime() + seed * 60_000;
  const clock = new Date(now);
  const seats = ['H-1', 'H-2', 'H-3'];
  const saturated = planLlm(seats.map(sick), seats.map((seat) => episode(seat, now)), POLICY, clock);
  const reservedShareKept = saturated.some((step) => step.action === 'resume-llm' && step.why.includes('reserved-share'));
  const switchedInsideTick = saturated.some((step) => step.action === 'propose-provider-switch' && step.why.includes('same-tick'));
  const billedPath = saturated.filter((step) => step.why.includes('billed')).length;
  const c1Green = seats.length > 0 && reservedShareKept && switchedInsideTick && billedPath === 0;
  const outside = planLlm(
    [{ seat: 'H-9', reasons: [], working: true, session: null, pane: 'p9', cls: 'healthy' }],
    [],
    POLICY,
    clock,
  );
  const e1Unchanged = outside.length === 0;
  return {
    cell: 'ELAN-BODY-BRAIN-CENTRAL-SUPPLY-1',
    scopeStopIfProdRequired: '범위 밖',
    seed,
    saturatedSeats: seats.length,
    steps: saturated,
    reservedShareKept,
    switchedInsideTick,
    billedPath,
    c1Verdict: c1Green ? 'green' : 'red',
    e1OutOfConditionUnchanged: e1Unchanged,
    e1Verdict: e1Unchanged ? 'green' : 'red',
    baseline: c1Green ? 'GREEN' : 'RED',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-BODY-BRAIN-CENTRAL-SUPPLY',
  title: '포화와 소진 이벤트의 RED 재현',
  async run() {
    const verdict = probeCentralSupplyBaseline(1);
    if (verdict.baseline === 'RED') {
      return {
        ok: false as const,
        reason: 'baseline-red',
        diff: `verdict=RED seats=${verdict.saturatedSeats} reserved=${verdict.reservedShareKept} sameTick=${verdict.switchedInsideTick} billed=${verdict.billedPath} outside=${verdict.e1OutOfConditionUnchanged}`,
      };
    }
    return { ok: true as const };
  },
}];
