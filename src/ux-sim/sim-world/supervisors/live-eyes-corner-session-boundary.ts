// LIVE-EYES-OPENING-CORNER-1 — LIVE-EYES-CORNER-SESSION-BOUNDARY
// Proves that a guest corner session stops listening and answering at the two-minute boundary or the evening spending limit,
// and accepts speech only from the guest holding the button.
import assert from 'node:assert/strict';
import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import type { SimWorldScenario } from '../types.js';

const policy = shippedPolicy as unknown as LiveEyesPolicy;

function makeWorld(root: string) {
  let at = 0;
  let tick: (() => void) | undefined;
  const toService: Record<string, unknown>[] = [];
  const eyes = createLiveEyes({
    root,
    policy,
    now: () => at,
    keyOf: async () => 'scene-key',
    post: async () => Response.json({ session: { id: 'scene-corner-session' }, transport: { sdp: 'v=0 answer' } }),
    attach: (_url, _key, events) => {
      events.open();
      return { send: (event: Record<string, unknown>) => toService.push(event), close: () => {} };
    },
    everySecond: (run) => { tick = run; return () => { tick = undefined; }; },
  });
  return {
    eyes,
    toService,
    run() { tick?.(); },
    set(seconds: number) { at = seconds * 1000; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LIVE-EYES-CORNER-SESSION-BOUNDARY',
    title: 'Session limits and button ownership stop unwanted listening',
    async run(ctx) {
      // C2a: two-minute boundary stops listening and answering even while the guest keeps speaking.
      const timed = makeWorld(`${ctx.universeRoot}/timed`);
      try {
        const start = await timed.eyes.startCorner('v=0 offer', false, { holder: 'guest-a' });
        assert.equal(start.ok, true, 'C2a expected the guest corner session to start');
        if (!start.ok) return { ok: false, reason: 'start failed', diff: 'expected a started session; start was refused' };
        for (let second = 9; second <= 117; second += 9) {
          timed.set(second);
          assert.deepEqual(timed.eyes.speak(start.id, 'guest-a'), { accepted: true, holder: 'guest-a' });
          const beat = timed.eyes.cornerBeat(start.id);
          assert.equal(beat.on, true, `C2a expected session to remain active at ${second}s`);
          timed.run();
        }
        timed.set(119);
        assert.deepEqual(timed.eyes.speak(start.id, 'guest-a'), { accepted: true, holder: 'guest-a' });
        const beforeLimit = timed.eyes.cornerBeat(start.id);
        assert.equal(beforeLimit.on, true, 'C2a expected session to remain active at 119s');
        assert.equal(beforeLimit.listening, true, 'C2a expected listening=true while button held before 120s');
        assert.equal(beforeLimit.answering, true, 'C2a expected answering=true while button held before 120s');
        timed.run();

        timed.set(120);
        timed.run();
        const atLimit = timed.eyes.cornerBeat(start.id);
        assert.equal(atLimit.on, false, 'C2a expected session to stop at 120s');
        assert.equal(atLimit.why, 'time-limit', 'C2a expected explicit time-limit reason');
        assert.equal(atLimit.listening, false, 'C2a expected listening=false at 120s');
        assert.equal(atLimit.answering, false, 'C2a expected answering=false at 120s');
        assert.equal(atLimit.holder, null, 'C2a expected button holder cleared at 120s');
        assert.deepEqual(timed.eyes.speak(start.id, 'guest-a'), { accepted: false, reason: 'ended' });
        assert.ok(timed.toService.some((event) => event.type === 'session.close'), 'C2a expected daemon to close service session');
        ctx.recorder.event('LIVE-EYES-CORNER-SESSION-BOUNDARY.C2a', { seconds: 120, why: atLimit.why });
      } finally {
        timed.eyes.shutdown();
      }

      // C2b: evening spending limit stops listening and answering and blocks new starts.
      const budget = makeWorld(`${ctx.universeRoot}/budget`);
      try {
        const start = await budget.eyes.startCorner('v=0 offer', false, { holder: 'guest-a', eveningLimitUsd: 0.07 });
        assert.equal(start.ok, true, 'C2b expected the budgeted corner session to start');
        if (!start.ok) return { ok: false, reason: 'budget start failed', diff: 'expected a started session; start was refused' };
        for (const second of [9, 18, 27, 36, 45, 54, 58]) {
          budget.set(second);
          budget.eyes.cornerBeat(start.id);
          budget.run();
        }
        assert.equal(budget.eyes.cornerBeat(start.id).on, true, 'C2b expected session active just below evening spending limit');
        budget.set(59);
        budget.run();
        const budgetEnd = budget.eyes.cornerBeat(start.id);
        assert.equal(budgetEnd.on, false, 'C2b expected session to stop at evening spending limit');
        assert.equal(budgetEnd.why, 'day-limit', 'C2b expected day-limit end reason');
        assert.equal(budgetEnd.listening, false, 'C2b expected listening=false at evening spending limit');
        assert.equal(budgetEnd.answering, false, 'C2b expected answering=false at evening spending limit');
        assert.deepEqual(budget.eyes.speak(start.id, 'guest-a'), { accepted: false, reason: 'ended' });
        assert.deepEqual(await budget.eyes.startCorner('v=0 offer', false, { eveningLimitUsd: 0.07 }), { ok: false, why: 'day-limit' });
        ctx.recorder.event('LIVE-EYES-CORNER-SESSION-BOUNDARY.C2b', { why: budgetEnd.why });
      } finally {
        budget.eyes.shutdown();
      }

      // E2: two guests speak at once; only the guest holding the button is heard.
      const owned = makeWorld(`${ctx.universeRoot}/owned`);
      try {
        const start = await owned.eyes.startCorner('v=0 offer', false);
        assert.equal(start.ok, true, 'E2 expected corner session to start without an initial holder');
        if (!start.ok) return { ok: false, reason: 'owned start failed', diff: 'expected a started session; start was refused' };
        assert.deepEqual(owned.eyes.speak(start.id, 'guest-a'), { accepted: false, reason: 'no-holder' });
        const idleBeat = owned.eyes.cornerBeat(start.id);
        assert.equal(idleBeat.on, true, 'E2 expected session on while idle');
        assert.equal(idleBeat.listening, false, 'E2 expected listening=false when nobody holds the button');
        assert.equal(idleBeat.answering, false, 'E2 expected answering=false when nobody holds the button');

        assert.equal(owned.eyes.holdButton(start.id, 'guest-a'), true, 'E2 expected guest-a to acquire button');
        assert.equal(owned.eyes.holdButton(start.id, 'guest-b'), false, 'E2 expected guest-b not to steal held button');
        assert.deepEqual(owned.eyes.speak(start.id, 'guest-b'), { accepted: false, reason: 'not-holder' });
        assert.deepEqual(owned.eyes.speak(start.id, 'guest-a'), { accepted: true, holder: 'guest-a' });
        assert.equal(owned.eyes.releaseButton(start.id, 'guest-b'), false, 'E2 expected non-holder not to release button');
        assert.equal(owned.eyes.releaseButton(start.id, 'guest-a'), true, 'E2 expected holder to release button');
        assert.equal(owned.eyes.holdButton(start.id, 'guest-b'), true, 'E2 expected guest-b to acquire button after release');
        assert.deepEqual(owned.eyes.speak(start.id, 'guest-a'), { accepted: false, reason: 'not-holder' });
        assert.deepEqual(owned.eyes.speak(start.id, 'guest-b'), { accepted: true, holder: 'guest-b' });
        ctx.recorder.event('LIVE-EYES-CORNER-SESSION-BOUNDARY.E2', { holderSwitched: true });
      } finally {
        owned.eyes.shutdown();
      }

      return { ok: true };
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-64297-PROOF',
    title: 'Corner session limits remain enforced after the scenario type repair',
    async run(ctx) {
      return simWorldScenarios[0]!.run(ctx);
    },
  },
];
