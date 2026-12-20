// HANDS-ACTIVE-POOL-WIRE (0.4.3 P1 · DSP):
// Verifies hand-steward reads hands.yaml active_pool (grok: 2, or-glm: 2, others: no-new-cell),
// assigns 0 cells to IDLE terra/codex hands, caps eln tabs to 2 grok + 2 or-glm (per-host spread),
// and keeps Claude Code / agy main hands unaffected.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filterByActivePool, llmActivePool } from '../../kit/resource-facts/llm-pack.js';
import type { AgentCard } from '../card.js';
import { emptyAgentState } from '../memory.js';
import type { BodyCtx } from '../runtime.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from './hand-steward.js';

function makeCard(): AgentCard {
  return {
    id: 'hand-steward',
    name: 'Hand Steward',
    address: 'DSP',
    role: 'dispatcher',
    temperament: 'steady',
    values: ['throughput'],
    subject: 'hand-pool',
    supervisor: 'OP',
    goal: 'Pair idle active-pool hands with ready cells',
    kpi: { name: 'idle_hands_with_ready_cells', unit: 'hands', target: 0, dir: 'at_most' },
    doneWhen: ['idle_hands_with_ready_cells <= 0'],
    rights: { actions: ['assign', 'unassign'], neverAuto: [], maxPerTick: 10, cooldownMin: 1 }, // 출처: 내부 문서 `CONDUCTOR`
    wake: { events: ['tick'], maxWaitMin: 5 }, // 출처: 내부 문서 `CONDUCTOR`
    heartbeatEveryMin: 15,
    voice: {
      perHourMax: 10, role: 'dispatcher',
      timeoutS: 0, // 출처: #41546 voice timeout fixture; 0 disables the budget.
    },
    escalateAfterMin: 60,
    soulText: '',
    focus: '',
    startLevel: 'live',
  };
}

describe('HANDS-ACTIVE-POOL-WIRE (hands.yaml active_pool enforced in DSP hand-steward)', () => {
  test('llmActivePool parses graphs/policies/llm/hands.yaml active_pool (per-host spread · others no-new-cell · terra tabs in the pool)', () => {
    const pool = llmActivePool();
    expect(pool).not.toBeNull();
    const modelTotal = Object.values(pool!.models).reduce((sum, n) => sum + n, 0);
    expect(pool!.size).not.toBe(0);
    // HANDS-POOL-DYNAMIC: the YAML is the limit — per-brain caps cover the max seats (the live pool is GUARDIAN's state record)
    expect(modelTotal).toBeGreaterThanOrEqual(pool!.size);
    expect(typeof pool!.models['grok']).toBe('number');
    expect(pool!.models['grok']).not.toBe(0);
    // Current hands.yaml caps; GUARDIAN zeroes them when codex runs out.
    expect(pool!.paced).toBe(true);
    expect(pool!.models['luna']).toBe(pool!.size);
    expect(pool!.others).toBe('no-new-cell');
    expect(pool!.spread).toBe('per-host');
  });

  test('IDLE terra/codex hands get 0 assignments; eln tabs obey active_pool caps (per-host spread); CC/agy main hands bypass cap', async () => {
    const livePool = llmActivePool()!;
    const perModelSlots = 2;
    const pool = { ...livePool, paced: false, size: perModelSlots * 2, models: { grok: perModelSlots, 'or-glm': perModelSlots } };
    const t0 = Date.UTC(2026, 11, 1, 12, 0, 0);
    const terraModel = livePool.modelSpecs['terra']?.model ?? 'terra';
    const grokModel = livePool.modelSpecs['grok']?.model ?? 'grok';
    const orGlmModel = livePool.modelSpecs['or-glm']?.model ?? 'or-glm';

    const hands: Hand[] = [
      // 2 IDLE terra/codex hands — MUST receive 0 assignments
      { seat: 'HAND-TERRA-1', state: 'idle', since: t0 - 600_000, runtime: 'eln', model: terraModel, host: 'host-a' },
      { seat: 'HAND-CODEX-1', state: 'idle', since: t0 - 590_000, runtime: 'codex', model: 'terra', host: 'host-b' },
      // 3 IDLE grok eln tabs across 2 hosts — cap 2 (1 per host preferred)
      { seat: 'HAND-GROK-1', state: 'idle', since: t0 - 500_000, runtime: 'eln', model: grokModel, host: 'host-a' },
      { seat: 'HAND-GROK-2', state: 'idle', since: t0 - 490_000, runtime: 'eln', model: 'grok', host: 'host-a' },
      { seat: 'HAND-GROK-3', state: 'idle', since: t0 - 480_000, runtime: 'eln', model: 'grok', host: 'host-b' },
      // 3 IDLE or-glm eln tabs across 2 hosts — cap 2 (1 per host preferred)
      { seat: 'HAND-GLM-1', state: 'idle', since: t0 - 400_000, runtime: 'eln', model: orGlmModel, host: 'host-a' },
      { seat: 'HAND-GLM-2', state: 'idle', since: t0 - 390_000, runtime: 'eln', model: 'or-glm', host: 'host-a' },
      { seat: 'HAND-GLM-3', state: 'idle', since: t0 - 380_000, runtime: 'eln', model: 'or-glm', host: 'host-b' },
      // Main subscription hands (Claude Code + agy) — NOT bounded by eln active_pool cap
      { seat: 'HAND-CC-1', state: 'idle', since: t0 - 300_000, runtime: 'claude-code', host: 'host-a' },
      { seat: 'HAND-AGY-1', state: 'idle', since: t0 - 290_000, runtime: 'agy', host: 'host-a' },
    ];

    const cells: Cell[] = Array.from({ length: 10 }, (_, i) => ({
      id: `CELL-${i + 1}`,
      title: `Ready work cell ${i + 1}`,
      status: 'yellow',
      priority: 'P0',
      paths: [],
    }));

    const filtered = filterByActivePool(hands, {}, pool);
    const eligibleSeats = filtered.eligible.map((h) => h.seat);
    expect(eligibleSeats).not.toContain('HAND-TERRA-1');
    expect(eligibleSeats).not.toContain('HAND-CODEX-1');
    // Main hands both included
    expect(eligibleSeats).toContain('HAND-CC-1');
    expect(eligibleSeats).toContain('HAND-AGY-1');
    // Exactly 2 grok (spread across host-a and host-b: HAND-GROK-1 + HAND-GROK-3)
    const eligibleGrok = eligibleSeats.filter((s) => s.startsWith('HAND-GROK-'));
    expect(eligibleGrok.sort()).toEqual(['HAND-GROK-1', 'HAND-GROK-3']);
    // Exactly 2 or-glm (spread across host-a and host-b: HAND-GLM-1 + HAND-GLM-3)
    const eligibleGlm = eligibleSeats.filter((s) => s.startsWith('HAND-GLM-'));
    expect(eligibleGlm.sort()).toEqual(['HAND-GLM-1', 'HAND-GLM-3']);

    // Drive full hand-steward observe -> plan -> assign body
    const hints: Record<string, Hint> = {};
    const assigned: Array<{ cell: string; seat: string }> = [];
    const deps: DspDeps = {
      readHands: () => hands,
      readCells: () => ({ version: '0.4.3', cells }),
      readHints: () => ({ ...hints }),
      readActivePool: () => pool,
      hint: (cell, seat) => {
        hints[cell] = { seat, until: new Date(t0 + 45 * 60_000).toISOString() };
        assigned.push({ cell, seat });
      },
      unhint: (cell) => {
        const had = Boolean(hints[cell]);
        delete hints[cell];
        return had;
      },
      modelFor: () => ({ line: 'model: ok', tier: 'medium' }),
      post: () => 1,
      wake: () => 'woke',
    };

    const card = makeCard();
    const stateRoot = mkdtempSync(join(tmpdir(), 'dsp-active-pool-'));
    try {
      const body = createBody({ stateRoot, card }, deps);
      const ctx: BodyCtx = { card, state: emptyAgentState(), now: new Date(t0), recall: null, level: 'live' };
      const obs = await body.observe(ctx);
      expect(obs.kpi).toBe(6); // 2 main + 2 grok + 2 or-glm
      const planned = body.plan(obs, ctx);
      expect(planned).toHaveLength(6);

      for (const act of planned) {
        const r = await body.actions[act.action]!.run(act.target, { ...ctx, obs, by: 'DSP' });
        expect(r.ok).toBe(true);
      }

      const assignedSeats = assigned.map((a) => a.seat);
      expect(assignedSeats.filter((s) => s.includes('TERRA') || s.includes('CODEX'))).toEqual([]);
      expect(assignedSeats.filter((s) => s.startsWith('HAND-GROK-'))).toHaveLength(2);
      expect(assignedSeats.filter((s) => s.startsWith('HAND-GLM-'))).toHaveLength(2);
      expect(assignedSeats).toContain('HAND-CC-1');
      expect(assignedSeats).toContain('HAND-AGY-1');

      // Defense-in-depth: direct assign action against an excluded terra hand is refused fail-closed.
      const refused = await body.actions.assign!.run('CELL-9@HAND-TERRA-1', { ...ctx, obs, by: 'DSP' });
      expect(refused.ok).toBe(false);
      expect(refused.line).toContain('active_pool');
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
});
