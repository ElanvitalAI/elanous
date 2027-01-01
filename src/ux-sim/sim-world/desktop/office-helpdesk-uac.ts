import assert from 'node:assert/strict';
import { createOfficeWindowsStepRunner, type OfficeHumanCard, type OfficeStep, type WindowsStepResult } from '../../../rtcu/office-windows-step-runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function fixture() {
  let now = 0;
  let ready = true;
  const timers: { callback: () => void; ms: number; cancelled: boolean }[] = [];
  const cards = new Map<string, OfficeHumanCard>();
  const events: string[] = [];
  const resumed: OfficeStep[] = [];
  const aborted: OfficeStep[] = [];
  const runner = createOfficeWindowsStepRunner('fixture-run', {
    // Inject at the Windows step execution boundary, never into a card/expected result.
    execute: async step => step.pc === 'fixture-unblocked' ? { status: 'done' }
      : { status: 'needs-human', reason: step.pc === 'fixture-elevated' ? 'elevation-required' : 'secure-desktop' },
    ready: async () => ready,
    resume: async step => { resumed.push(step); return { status: 'done' } as WindowsStepResult; },
    abort: step => { aborted.push(step); },
    upsertCard: value => { cards.set(value.id, value); },
    transition: (step, status) => events.push(`${step.pc}:${status}`),
    now: () => now,
    schedule(callback, ms) {
      const timer = { callback, ms, cancelled: false }; timers.push(timer);
      return () => { timer.cancelled = true; };
    },
  });
  const step = (pc = 'fixture-elevated'): OfficeStep => ({ pc, step: 'fixture-step', ref: { run: 'fixture-run', node: 'windows', graph: 'office' } });
  const reply = (pc = 'fixture-elevated') => ({ runId: 'fixture-run', pc, step: 'fixture-step', handoffId: [...cards.values()][0]?.targets.find(t => t.pc === pc)?.handoffId ?? '' });
  return { runner, cards, events, resumed, aborted, step, reply,
    setReady: (value: boolean) => { ready = value; },
    expire: () => { now = Math.max(...timers.map(t => t.ms)); for (const t of timers) if (!t.cancelled) t.callback(); },
  };
}
const cases = [
  ['GOAL-OFFICE-HELPDESK-UAC-NEEDS-HUMAN-CARD-PROOF', async () => {
    const f = fixture(); const step = f.step();
    await f.runner.run(step);
    assert.equal(f.cards.size, 1);
    const card = [...f.cards.values()][0];
    assert.equal(card.status, 'needs-human');
    assert.deepEqual(card.targets.map(t => [t.pc, t.reason]), [[step.pc, 'elevation-required']]);
    assert.equal(card.blocked.humanAction, 'Review and respond to the Windows prompt on each listed PC.');
    assert.ok(card.blocked.what.includes('elevation or the secure desktop'));
    assert.equal(f.resumed.length, 0);
    f.setReady(false);
    assert.equal(await f.runner.humanActed(f.reply()), false);
    f.setReady(true);
    assert.equal(await f.runner.humanActed({ ...f.reply(), runId: 'fixture-stale' }), false);
    const replies = await Promise.all([f.runner.humanActed(f.reply()), f.runner.humanActed(f.reply())]);
    assert.deepEqual(replies, [true, false]);
    await f.runner.run(step);
    assert.deepEqual(f.resumed, [step]);
    assert.equal(f.resumed[0].ref.run, card.runId);
    assert.equal(f.cards.size, 1);
    assert.equal([...f.cards.values()][0].status, 'resolved');
  }],
  ['OFFICE-HELPDESK-UAC-TTL', async () => {
    const f = fixture(); await f.runner.run(f.step());
    await assert.rejects(f.runner.run({ ...f.step(), step: 'fixture-next' }), /awaits human/);
    f.expire();
    assert.deepEqual(f.aborted, [f.step()]);
    assert.equal(await f.runner.humanActed(f.reply()), false);
    await f.runner.run(f.step('fixture-unblocked'));
    assert.ok(f.events.includes('fixture-unblocked:done'));
    assert.ok(f.events.includes('fixture-elevated:aborted:human-timeout'));
    assert.equal(f.resumed.length, 0);
  }],
  ['OFFICE-HELPDESK-UAC-GROUPED', async () => {
    const f = fixture();
    await Promise.all([f.runner.run(f.step()), f.runner.run(f.step('fixture-secure'))]);
    assert.equal(f.cards.size, 1);
    const card = [...f.cards.values()][0];
    assert.equal(card.targets.length, 2);
    assert.deepEqual(card.targets.map(t => t.reason).sort(), ['elevation-required', 'secure-desktop']);
    await f.runner.humanActed(f.reply());
    assert.equal([...f.cards.values()][0].targets.length, 1);
    await f.runner.humanActed(f.reply('fixture-secure'));
    assert.equal(f.resumed.length, 2);
    assert.ok(f.resumed.every(s => s.ref.run === card.runId));
    assert.equal(f.cards.size, 1);
  }],
] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, run]) => ({
  id, title: id,
  async run(ctx) {
    try { await run(); ctx.recorder.event('office.uac.proof', { id }); return { ok: true }; }
    catch (error) { return simWorldFailure('Office Windows human handoff failed', String(error)); }
  },
}));
