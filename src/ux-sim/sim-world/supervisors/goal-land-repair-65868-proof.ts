import assert from 'node:assert/strict';
import { simWorldScenarios as preservedDebate } from './cause-elsewhere-877ada9266-2.js';
import type { SimWorldScenario } from '../types.js';

// The delegated scenario runs the fleet scene, including both the chair closing
// and the budget-exhausted debate, through runPattern with a fake brain.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65868-PROOF',
  title: 'A chair closes when the debate budget permits',
  async run(ctx) {
    let closing: unknown;
    const result = await preservedDebate[0]!.run({
      ...ctx,
      recorder: { ...ctx.recorder, event(name, data) {
        ctx.recorder.event(name, data);
        if (name === 'chair-closing') closing = data;
      } },
    });
    assert.deepEqual(result, { ok: true });
    const event = closing as { debate?: unknown; endReason?: unknown; prompt?: string } | undefined;
    // source: #65868 — the existing six-turn debate closes on its fifth turn.
    assert.deepEqual(event?.debate, { reason: 'nothing-new', turns: 5, closing: 'Chair closing', stopReason: 'nothing new after the chair took its turn' });
    assert.equal(event?.endReason, 'done');
    assert.match(event?.prompt ?? '', /member "a"/u);
    assert.match(event?.prompt ?? '', /give a short closing answer/u);
    return { ok: true };
  },
}];
