import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createMemberCreditLedger } from '../../../live-eyes/credits.js';
import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import type { SimWorldScenario } from '../types.js';

const policy: LiveEyesPolicy = {
  model: 'test',
  voice: { ko: 'ko', other: 'en' },
  sessions_url: 'https://example.invalid',
  watch_url: 'wss://example.invalid/{id}',
  keys: ['test'],
  usd_per_minute: { voice: 0.05, seeing: 0.01, standby: 0.01 },
  day_limit_usd: 1,
  frame_every_ms: 1000,
  quiet_end_s: 1000,
  page_gone_s: 1000,
  watch_must_open_s: 1000,
  note_every_s: 1000,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66150-PROOF',
  title: 'Live-eyes member credit reservation and settlement recover cleanly on ledger errors and missing accounts',
  async run(ctx) {
    // 1. Member without a credit account cannot open an unfunded talk.
    let noAccountPosts = 0;
    const noAccountEyes = createLiveEyes({
      root: join(ctx.universeRoot, 'no-account'),
      policy,
      keyOf: async () => 'key',
      post: async () => {
        noAccountPosts += 1;
        return Response.json({ session: { id: 'service' }, transport: { sdp: 'answer' } });
      },
      attach: () => ({ send() {}, close() {} }),
      everySecond: () => () => {},
    });
    try {
      const refused = await noAccountEyes.start('v=0 offer', false, undefined, 'member');
      assert.deepEqual(refused, { ok: false, why: 'credits-exhausted' });
      assert.equal(noAccountPosts, 0);
    } finally {
      noAccountEyes.shutdown();
    }

    // 2. Interrupted settlement closes the service and can be retried cleanly.
    const settleLedger = createMemberCreditLedger({ member: 0.12 });
    let settleAt = 0;
    let settleCalls = 0;
    let settleCloses = 0;
    const settleEyes = createLiveEyes({
      root: join(ctx.universeRoot, 'settle'),
      policy,
      now: () => settleAt,
      credits: {
        ...settleLedger,
        settleTalk(member, talk, used) {
          if (++settleCalls === 1) throw new Error('settlement unavailable');
          return settleLedger.settleTalk(member, talk, used);
        },
      },
      keyOf: async () => 'key',
      post: async () => Response.json({ session: { id: 'service' }, transport: { sdp: 'answer' } }),
      attach: (_url, _key, events) => {
        events.open();
        return {
          send(event) { if (event.type === 'session.close') settleCloses += 1; },
          close() {},
        };
      },
      everySecond: () => () => {},
    });
    try {
      const started = await settleEyes.start('v=0 offer', false, undefined, 'member');
      assert.equal(started.ok, true);
      if (!started.ok) throw new Error('expected funded talk');
      settleAt = 10_000;
      const firstStop = settleEyes.stop(started.id);
      assert.equal(firstStop.on, false);
      assert.equal(firstStop.why, 'person');
      assert.equal(settleCloses, 1);
      const retryStop = settleEyes.stop(started.id);
      assert.equal(retryStop.on, false);
      assert.equal(retryStop.why, 'person');
      assert.equal(settleLedger.balanceOf('member'), 0.11);
      assert.equal(settleLedger.heldOf('member'), 0);
    } finally {
      settleEyes.shutdown();
    }

    // 3. Reservation error on minute 1 closes a funded talk without debt.
    const reserveLedger = createMemberCreditLedger({ member: 0.12 });
    let reserveAt = 0;
    let tick = () => {};
    let reserveCloses = 0;
    const reserveEyes = createLiveEyes({
      root: join(ctx.universeRoot, 'reserve'),
      policy,
      now: () => reserveAt,
      credits: {
        ...reserveLedger,
        reserveMinute(member, talk, minute, amount) {
          if (minute === 1) throw new Error('ledger unavailable');
          return reserveLedger.reserveMinute(member, talk, minute, amount);
        },
      },
      keyOf: async () => 'key',
      post: async () => Response.json({ session: { id: 'service' }, transport: { sdp: 'answer' } }),
      attach: (_url, _key, events) => {
        events.open();
        return {
          send(event) { if (event.type === 'session.close') reserveCloses += 1; },
          close() {},
        };
      },
      everySecond: (run) => { tick = run; return () => {}; },
    });
    try {
      const started = await reserveEyes.start('v=0 offer', false, undefined, 'member');
      assert.equal(started.ok, true);
      if (!started.ok) throw new Error('expected funded talk');
      reserveAt = 60_000;
      tick();
      const beat = reserveEyes.beat(started.id);
      assert.equal(beat.on, false);
      assert.equal(beat.why, 'credits-exhausted');
      assert.equal(reserveCloses, 1);
      assert.equal(reserveLedger.balanceOf('member'), 0.06);
      assert.equal(reserveLedger.heldOf('member'), 0);
    } finally {
      reserveEyes.shutdown();
    }

    ctx.recorder.event('live-eyes.land-repair-66150.proof', {
      noAccountPosts,
      settleCalls,
      settleCloses,
      reserveCloses,
    });
    return { ok: true };
  },
}];