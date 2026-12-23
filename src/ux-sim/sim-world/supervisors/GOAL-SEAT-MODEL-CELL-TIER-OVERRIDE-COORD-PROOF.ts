import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { composeLlmAccounts, readLlmPackRaw } from '../../../kit/resource-facts/llm-pack.js';
import { lintPack } from '../../../kit/resource-facts/llm-accounts.js';
import { liveSeatRoles } from '../../../kit/seat-area/index.js';
import { enforceHandModelPolicy } from '../../../seat/hand-model-enforce.js';
import { applySeatModelDirective, claimModelDirective, type HandPlan, readSeatModelDirective, seatModelPath, writeSeatModelDirective } from '../../../seat/model-by-difficulty.js';
import { writeSeatModelDesired } from '../../../seat/seat-model-desired.js';
import { createAutopilot } from '../../../session-autopilot/autopilot.js';
import { workNext } from '../../../steward/space/work-next.js';
import { createSeatWorkPull } from '../../../tui/seat-work-pull.js';
import { convergeSeatModelForSession } from '../../../tui-client/seat-model-converge.js';
import type { SimWorldScenario } from '../types.js';

const seat = 'DIRECTOR';
const hand = 'HAND-01';
const cell = { id: 'DOCS-SPELLING', title: 'Fix docs/spelling.md', status: 'yellow', updatedAt: new Date(0).toISOString() } as const;

export async function turn(root: string) {
  const selections: string[] = [];
  const select = (_: string, choice: { model: string }) => { selections.push(choice.model); };
  const sessionId = root;
  const result = await convergeSeatModelForSession(sessionId, {
    seat, stateRoot: root, instanceRoot: root, current: () => ({}), preflight: async () => null, select,
  });
  for (const lastAppliedAt of [null, cell.updatedAt]) {
    applySeatModelDirective({ root, seat, sessionId, lastAppliedAt, select, clear: () => selections.push('cleared') });
  }
  return { kind: result.kind, selections };
}

export async function scene(root: string) {
  const raw = readLlmPackRaw().raw!;
  const hands = lintPack(composeLlmAccounts(raw, 'no-subscription')).pack!.handModels!;
  const tier = (name: 'easy' | 'medium' | 'hard') => hands.tiers[name].map(id => ({ ...hands.models[id]!, id }));
  const plan: HandPlan = { source: 'pack', fallback: hands.fallback,
    tiers: { easy: tier('easy'), medium: tier('medium'), hard: tier('hard') } };
  const easy = plan.tiers.easy[0]!;
  const subscribed = lintPack(composeLlmAccounts(raw, 'subscription')).pack!.handModels!;
  const desired = subscribed.models[subscribed.tiers.hard[0]!]!;
  assert.notEqual(easy.model, desired.model);
  const opts = { root, priorAttempts: () => 0, usedShare: (p: string) => p === easy.provider ? 0 : 1,
    pick: { plan, mix: null, paysBySubscription: () => true, creditsAllowed: () => false } };
  const roles = liveSeatRoles().policy.seats.filter(s => s.rule.kind === 'coordinator');
  assert(roles.some(s => s.key === seat));
  const leases: string[] = [];
  const pulls: string[] = [];
  const probes: string[] = [];
  for (const id of [...roles.map(s => s.key), hand]) {
    const claim = claimModelDirective(id, cell.id, cell, opts);
    if (id !== hand) {
      assert.equal(claim, null, id);
      assert(!existsSync(seatModelPath(root, id)));
    }
    const result = workNext(id, { now: Date.now, version: '0.4.20', cells: () => [cell], scopeOf: () => seat,
      lastActiveMs: () => undefined, swap: () => { leases.push(id); return { outcome: 'swapped' }; },
    }, { handPull: true });
    assert.equal(result.code, id === hand ? 0 : 3, result.line);
    createSeatWorkPull({ seat: id, busy: () => false, waitingOn: () => null, queueWake: {}, enqueueNotice() {}, injectKey() {},
      pull: () => { pulls.push(id); return { kind: 'no-work', evidence: 'empty' }; } })();
    const pilot = createAutopilot({ file: join(root, id, 'state.json'), seat: id,
      handPull: () => { probes.push(id); return { cell: 'none', workNextAvailable: true }; } });
    pilot.set({ on: true }, 'slash');
    pilot.turnEnded({ selfInitiated: false, failed: false });
  }
  for (const events of [leases, pulls, probes]) assert.deepEqual(events, [hand]);
  const d = readSeatModelDirective(root, hand)!;
  assert.equal(d.tier, 'easy');
  assert.equal(d.model, easy.model);
  const applied: string[] = [];
  applySeatModelDirective({ root, seat: hand, sessionId: hand, lastAppliedAt: null, select: (_, m) => applied.push(m.model) });
  assert.deepEqual(applied, [easy.model]);

  const written = writeSeatModelDesired({ stateRoot: root, seat, model: desired.model, by: 'KING', now: () => new Date(0) });
  assert(written.ok);
  const stale = { ...d, seat };
  writeSeatModelDirective(root, stale);
  assert(!existsSync(seatModelPath(root, seat)), 'Coordinator must not write a difficulty directive');
  // Simulate a previous binary's file, newer than the operator's choice.
  writeFileSync(seatModelPath(root, seat), JSON.stringify(stale));
  const sweep = enforceHandModelPolicy([{ seat, model: desired.model }], {
    root, now: new Date(), opSeat: 'OP', claudeLaunchModel: desired.model, usedShare: opts.usedShare,
  });
  assert.equal(sweep.verdicts[0]?.kind, 'exempt');
  const expected = { kind: 'applied', selections: [written.choice.selection.model] };
  assert.deepEqual(await turn(root), expected, 'Coordinator must keep its seat model when a newer difficulty directive exists');
  assert.deepEqual(readSeatModelDirective(root, seat), stale);
  return expected;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SEAT-MODEL-CELL-TIER-OVERRIDE-COORD-PROOF',
  title: 'Coordinator seats keep their ledger model and never pull hand leases',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'coord-model-'));
    try {
      ctx.recorder.event('seat.model', await scene(root));
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Coordinator model or lease invariant failed', diff: String(error) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
