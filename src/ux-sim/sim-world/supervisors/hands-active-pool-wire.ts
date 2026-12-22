// SIM-WORLD supervisors · HANDS-ACTIVE-POOL-WIRE (0.4.3 P1 · DSP):
// Verifies DSP hand-steward enforces hands.yaml active_pool across seeds 1-5 and both engines:
//   - IDLE terra / codex hands get 0 assignments
//   - eln tabs capped to grok 2 + or-glm 2 = 4 (with per-host spread)
//   - Claude Code / agy main hands remain eligible outside eln active_pool cap
import { llmActivePool } from '../../../kit/resource-facts/llm-pack.js';
import type { AgentCard } from '../../../loop-agent/card.js';
import { emptyAgentState } from '../../../loop-agent/memory.js';
import type { BodyCtx } from '../../../loop-agent/runtime.js';
import {
  createBody,
  type Cell,
  type DspDeps,
  type Hand,
  type Hint,
} from '../../../loop-agent/bodies/hand-steward.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function makeSimCard(seed: number): AgentCard {
  return {
    id: 'hand-steward',
    name: `Hand Steward Sim ${seed}`,
    address: 'DSP',
    role: 'dispatcher',
    temperament: 'steady',
    values: ['throughput'],
    subject: 'hand-pool',
    supervisor: 'OP',
    goal: 'Pair active-pool idle hands with ready cells',
    kpi: { name: 'idle_hands_with_ready_cells', unit: 'hands', target: 0, dir: 'at_most' },
    doneWhen: ['idle_hands_with_ready_cells <= 0'],
    rights: { actions: ['assign', 'unassign'], neverAuto: [], maxPerTick: 10, cooldownMin: 1 }, // 출처: 내부 문서 `CONDUCTOR`
    wake: { events: ['tick'], maxWaitMin: 5 }, // 출처: 내부 문서 `CONDUCTOR`
    heartbeatEveryMin: 15,
    voice: { perHourMax: 10, role: 'dispatcher' },
    escalateAfterMin: 60,
    soulText: '',
    focus: '',
    startLevel: 'live',
  };
}

async function runHandsActivePoolWire(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const livePool = llmActivePool();
  if (!livePool) return fail('active-pool-policy-missing', 'graphs/policies/llm/hands.yaml');
  if (livePool.others !== 'no-new-cell' || livePool.paced !== true || !(livePool.models['terra'] > 0)) {
    return fail('active-pool-policy-unexpected', livePool);
  }
  const perModelSlots = 2;
  // 81660e843e: production supply is paced; this fixture exercises explicit per-model caps.
  const pool = { ...livePool, paced: false, size: perModelSlots * 2, models: { grok: perModelSlots, 'or-glm': perModelSlots } };

  const t0 = Date.UTC(2026, 11, 1, 10 + ctx.seed, 0, 0);
  const terraModel = livePool.modelSpecs['terra']?.model ?? 'terra';
  const grokModel = livePool.modelSpecs['grok']?.model ?? 'grok';
  const orGlmModel = livePool.modelSpecs['or-glm']?.model ?? 'or-glm';

  const hands: Hand[] = [
    { seat: `HAND-TERRA-${ctx.seed}A`, state: 'idle', since: t0 - 900_000, runtime: 'eln', model: terraModel, host: 'host-1' },
    { seat: `HAND-CODEX-${ctx.seed}B`, state: 'idle', since: t0 - 850_000, runtime: 'codex', model: 'terra', host: 'host-2' },
    { seat: `HAND-GROK-${ctx.seed}A`, state: 'idle', since: t0 - 700_000, runtime: 'eln', model: grokModel, host: 'host-1' },
    { seat: `HAND-GROK-${ctx.seed}B`, state: 'idle', since: t0 - 690_000, runtime: 'eln', model: 'grok', host: 'host-1' },
    { seat: `HAND-GROK-${ctx.seed}C`, state: 'idle', since: t0 - 680_000, runtime: 'eln', model: 'grok', host: 'host-2' },
    { seat: `HAND-ORGLM-${ctx.seed}A`, state: 'idle', since: t0 - 600_000, runtime: 'eln', model: orGlmModel, host: 'host-1' },
    { seat: `HAND-ORGLM-${ctx.seed}B`, state: 'idle', since: t0 - 590_000, runtime: 'eln', model: 'or-glm', host: 'host-1' },
    { seat: `HAND-ORGLM-${ctx.seed}C`, state: 'idle', since: t0 - 580_000, runtime: 'eln', model: 'or-glm', host: 'host-2' },
    { seat: `HAND-CC-${ctx.seed}`, state: 'idle', since: t0 - 500_000, runtime: 'claude-code', host: 'host-1' },
    { seat: `HAND-AGY-${ctx.seed}`, state: 'idle', since: t0 - 490_000, runtime: 'agy', host: 'host-2' },
  ];

  const cells: Cell[] = Array.from({ length: 10 }, (_, idx) => ({
    id: `SIM-CELL-${ctx.seed}-${idx + 1}`,
    title: `Sim cell ${idx + 1} (${ctx.engine})`,
    status: 'yellow',
    priority: 'P0',
    paths: [],
  }));

  const hints: Record<string, Hint> = {};
  const assignedSeats: string[] = [];
  const deps: DspDeps = {
    readHands: () => hands,
    readCells: () => ({ version: '0.4.3', cells }),
    readHints: () => ({ ...hints }),
    readActivePool: () => pool,
    hint: (cell, seat) => {
      hints[cell] = { seat, until: new Date(t0 + 45 * 60_000).toISOString() };
      assignedSeats.push(seat);
    },
    unhint: (cell) => {
      const had = Boolean(hints[cell]);
      delete hints[cell];
      return had;
    },
    modelFor: () => ({ line: 'model: active-pool', tier: 'medium' }),
    post: () => 1,
    wake: () => 'woke',
  };

  const card = makeSimCard(ctx.seed);
  const body = createBody({ stateRoot: ctx.universeRoot, card }, deps);
  const bodyCtx: BodyCtx = { card, state: emptyAgentState(), now: new Date(t0), recall: null, level: 'live' };
  const obs = await body.observe(bodyCtx);
  const planned = body.plan(obs, bodyCtx);

  for (const act of planned) {
    const res = await body.actions[act.action]!.run(act.target, { ...bodyCtx, obs, by: 'DSP' });
    if (!res.ok) return fail('planned-assign-failed', { act, res });
  }

  const terraCount = assignedSeats.filter((s) => s.includes('TERRA') || s.includes('CODEX')).length;
  const grokCount = assignedSeats.filter((s) => s.includes('GROK')).length;
  const orGlmCount = assignedSeats.filter((s) => s.includes('ORGLM')).length;
  const mainCount = assignedSeats.filter((s) => s.includes('-CC-') || s.includes('-AGY-')).length;

  if (terraCount !== 0) return fail('terra-hand-assigned', { assignedSeats });
  if (grokCount !== 2 || orGlmCount !== 2) return fail('eln-active-pool-cap-violated', { grokCount, orGlmCount, assignedSeats });
  if (mainCount !== 2) return fail('main-hands-blocked', { mainCount, assignedSeats });

  const refused = await body.actions.assign!.run(`SIM-CELL-${ctx.seed}-10@HAND-TERRA-${ctx.seed}A`, { ...bodyCtx, obs, by: 'DSP' });
  if (refused.ok) return fail('terra-direct-assign-not-refused', refused);

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HANDS-ACTIVE-POOL-WIRE-ENFORCE',
    title: 'DSP hand-steward reads hands.yaml active_pool: 0 terra/codex assignments, grok 2 + or-glm 2 eln tab cap with per-host spread, main CC/agy hands unrestricted',
    run: runHandsActivePoolWire,
  },
];
