// DSP-ASSIGN-PAIRING-FAIL-1 — synthetic budget-defer scene case for C1 and E1:
// Budget deferral precedes acquiring the hand action lease despite a slow first wake eating the assign budget.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withHandActionLease } from '../../../kit/elan-resident/hand-action-lease.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function makeHarness(root: string, wakeSec: number, seed: number) {
  const baseMs = Date.parse('2026-12-09T10:08:00Z') + seed * 1_000;
  let now = baseMs;
  const t0 = new Date(baseMs);
  mkdirSync(root, { recursive: true });
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const hands: Hand[] = [`HAND-${seed}-A`, `HAND-${seed}-B`, `HAND-${seed}-C`].map((seat, i) => ({
    seat,
    state: 'idle',
    since: baseMs - (30 - i) * 60_000,
  }));
  const cells: Cell[] = [`RDY-${seed}-1`, `RDY-${seed}-2`, `RDY-${seed}-3`].map((id) => ({
    id,
    title: id,
    status: 'yellow',
    priority: 'P0',
    paths: [],
  }));
  const hints: Record<string, Hint> = {};
  const deps: DspDeps = {
    readHands: () => hands.map((h) => ({ ...h })),
    readCells: () => ({ version: '0.4.11', cells: cells.map((c) => ({ ...c })) }),
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: new Date(now + 45 * 60_000).toISOString() }; },
    unhint: (cell) => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: () => 700,
    wake: () => { now += wakeSec * 1000; return 'wake typed'; },
    clock: () => now,
  };
  return { root, card, t0, ports, hands, body: createBody({ stateRoot: root, card }, deps) };
}

export async function runDspAssignPairingFailBudgetScene(universeRoot: string, seed = 1): Promise<SimWorldScenarioOutcome & { readonly actedCount?: number; readonly deferredCount?: number }> {
  // E1/C1: Slow first wake (40s > 25s assign budget) defers remaining hands before taking their lease.
  const budgetHarness = makeHarness(join(universeRoot, `s${seed}-budget`), 40, seed);
  const rBudget = await tickAgent(budgetHarness.card, budgetHarness.body, budgetHarness.ports, budgetHarness.t0);
  if (rBudget.failed.length !== 0 || rBudget.acted.length !== 1 || (rBudget.deferred ?? []).length !== 2) {
    return {
      ok: false,
      reason: 'DSP-ASSIGN-PAIRING-FAIL',
      diff: `expected 1 acted, 2 deferred, 0 failed on slow first wake; got ${JSON.stringify(rBudget)}`,
    };
  }
  for (const seat of [budgetHarness.hands[1]!.seat, budgetHarness.hands[2]!.seat]) {
    const leaseCheck = await withHandActionLease(budgetHarness.root, seat, budgetHarness.t0, async () => 'free');
    if (!leaseCheck.acquired) {
      return {
        ok: false,
        reason: 'DSP-ASSIGN-PAIRING-FAIL',
        diff: `budget-deferred hand ${seat} still held action lease: ${leaseCheck.reason}`,
      };
    }
  }

  // Contended lease by another actor defers cleanly without parking failures; fast wake pairs all 3 cleanly.
  const heldHarness = makeHarness(join(universeRoot, `s${seed}-held`), 0, seed);
  let release!: () => void;
  const holding = withHandActionLease(heldHarness.root, heldHarness.hands[0]!.seat, heldHarness.t0, () => new Promise<void>((res) => { release = res; }));
  const rHeld = await tickAgent(heldHarness.card, heldHarness.body, heldHarness.ports, heldHarness.t0);
  release();
  await holding;
  if (
    rHeld.failed.length !== 0 ||
    !(rHeld.deferred ?? []).some((l) => l.includes(heldHarness.hands[0]!.seat) && l.includes('lease is held')) ||
    rHeld.acted.length !== 2 ||
    Object.keys(heldHarness.ports.memory.readState().failStreak ?? {}).length !== 0
  ) {
    return {
      ok: false,
      reason: 'DSP-ASSIGN-PAIRING-FAIL',
      diff: `expected held lease deferral without failStreak; got ${JSON.stringify(rHeld)}`,
    };
  }

  return { ok: true, actedCount: rBudget.acted.length, deferredCount: (rBudget.deferred ?? []).length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DSP-ASSIGN-PAIRING-FAIL',
    title: 'Budget deferral precedes the hand lease despite a slow first wake',
    async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
      const res = await runDspAssignPairingFailBudgetScene(ctx.universeRoot, ctx.seed);
      ctx.recorder.event('dsp.assign-pairing-fail.budget', {
        seed: ctx.seed,
        actedCount: res.actedCount ?? 0,
        deferredCount: res.deferredCount ?? 0,
      });
      return res.ok ? { ok: true } : res;
    },
  },
];
