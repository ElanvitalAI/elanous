import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createMemberCreditLedger, type MemberCreditAccount } from '../../../live-eyes/credits.js';
import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import type { SimWorldScenario } from '../types.js';

const MINUTE_USD = 0.06;
const HOUSE_KEY = 'house-secret-key';

const policy: LiveEyesPolicy = {
  model: 'scene-live-model',
  voice: { ko: 'scene-ko', other: 'scene-other' },
  sessions_url: 'https://scene.invalid/live/sessions',
  watch_url: 'wss://scene.invalid/live/sessions/{id}/attach',
  keys: ['OPENAI_LIVE_TRIAL_KEY'],
  usd_per_minute: { voice: 0.05, seeing: 0.01, standby: 0.01 },
  // Deliberately smaller than member credit balances to prove local day_limit_usd is not the credit ledger.
  day_limit_usd: 0.01,
  frame_every_ms: 1000,
  quiet_end_s: 1000,
  page_gone_s: 1000,
  watch_must_open_s: 8,
  note_every_s: 15,
};

function makeMemberDoor(root: string, credits: MemberCreditAccount, memberId: string) {
  let at = 0;
  let tick: (() => void) | undefined;
  let posts = 0;
  const toService: Record<string, unknown>[] = [];
  const eyes = createLiveEyes({
    root,
    policy,
    credits,
    now: () => at,
    keyOf: async () => HOUSE_KEY,
    post: async (_url, init) => {
      posts += 1;
      assert.equal(init.headers.authorization, `Bearer ${HOUSE_KEY}`, 'house key must stay at daemon boundary');
      return Response.json({ session: { id: `member-session-${posts}` }, transport: { sdp: 'v=0 answer' } });
    },
    attach: (_url, key, events) => {
      assert.equal(key, HOUSE_KEY, 'watch attach must use house key at daemon boundary');
      events.open();
      return { send: (event: Record<string, unknown>) => toService.push(event), close: () => {} };
    },
    everySecond: (run) => { tick = run; return () => { tick = undefined; }; },
  });

  const call = async (body: Record<string, unknown>, token = `tok-${memberId}`) => {
    const response = await handleLiveEyes(
      new Request(`http://scene${LIVE_EYES_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
      eyes,
      async () => ({ stopped: true }),
      () => false,
      async (req) => (req.headers.get('authorization') === `Bearer tok-${memberId}` ? memberId : null),
    );
    const raw = await response.text();
    assert.equal(raw.includes(HOUSE_KEY), false, 'house key must never reach the member computer');
    return JSON.parse(raw) as Record<string, unknown>;
  };

  return {
    call,
    eyes,
    toService,
    posts: () => posts,
    run() { tick?.(); },
    set(seconds: number) { at = seconds * 1000; },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-MEMBER-CREDITS',
  title: 'Member live talk reserves each minute, ends before unfunded minute, refunds unused seconds, and prevents concurrent overspend',
  async run(ctx) {
    const ledger = createMemberCreditLedger({
      'member-two-min': MINUTE_USD * 2,
      'member-ten-sec': MINUTE_USD * 2,
      'member-race': MINUTE_USD,
    });

    // 1. Reserve each minute before it starts, and end before an unfunded minute (ignoring low local day_limit_usd).
    const door = makeMemberDoor(join(ctx.universeRoot, 'two-min'), ledger, 'member-two-min');
    const unauth = await door.call({ do: 'start', sdp: 'v=0 offer' }, 'wrong-token');
    assert.equal(unauth.ok, false, 'unauthenticated request must be refused');

    const started = await door.call({ do: 'start', sdp: 'v=0 member offer' });
    assert.equal(started.ok, true, 'authenticated member with 2 minutes of credit must start even when local day_limit_usd is 0.01');
    assert.equal(ledger.balanceOf('member-two-min'), 0.06, 'minute 0 must be reserved before minute 1 starts');
    assert.equal(ledger.heldOf('member-two-min'), 0.06, 'minute 0 must be held');

    door.set(60);
    door.run();
    const minuteTwo = await door.call({ do: 'beat', id: String(started.id) });
    assert.equal(minuteTwo.on, true, 'minute 1 must be reserved before minute 2 starts');
    assert.equal(ledger.balanceOf('member-two-min'), 0, 'all 2 minutes should now be reserved');
    assert.equal(ledger.heldOf('member-two-min'), 0.12, 'both minutes should be held');

    door.set(120);
    door.run();
    const ended = await door.call({ do: 'beat', id: String(started.id) });
    assert.equal(ended.on, false, 'talk must end before an unfunded minute starts');
    assert.equal(ended.why, 'credits-exhausted', 'end reason must be credits-exhausted');
    assert.equal(ledger.balanceOf('member-two-min'), 0, 'no remaining credits after 2 full minutes');
    assert.equal(ledger.heldOf('member-two-min'), 0, 'holds must be cleared on settlement');
    assert.equal(door.toService.filter(e => e.type === 'session.close').length, 1, 'provider session must close once');

    // 2. Return the unused portion after a 10-second talk.
    const shortDoor = makeMemberDoor(join(ctx.universeRoot, 'ten-sec'), ledger, 'member-ten-sec');
    const shortStart = await shortDoor.call({ do: 'start', sdp: 'v=0 short offer' });
    assert.equal(shortStart.ok, true, 'ten-second talk should start');
    assert.equal(ledger.balanceOf('member-ten-sec'), 0.06, 'one minute reserved upfront');
    shortDoor.set(10);
    const stopped = await shortDoor.call({ do: 'stop', id: String(shortStart.id) });
    assert.equal(stopped.on, false, 'stopped talk must be off');
    assert.equal(stopped.why, 'person', 'stopped talk reason must be person');
    assert.equal(ledger.heldOf('member-ten-sec'), 0, 'hold must be released after settlement');
    assert.equal(ledger.balanceOf('member-ten-sec'), 0.11, 'unused 50s (0.05) must be returned, leaving 0.11');

    // 3. Atomically prevent two concurrent talks from spending the last credits.
    const raceA = makeMemberDoor(join(ctx.universeRoot, 'race-a'), ledger, 'member-race');
    const raceB = makeMemberDoor(join(ctx.universeRoot, 'race-b'), ledger, 'member-race');
    const [resA, resB] = await Promise.all([
      raceA.call({ do: 'start', sdp: 'v=0 race A' }),
      raceB.call({ do: 'start', sdp: 'v=0 race B' }),
    ]);
    const successes = [resA, resB].filter(r => r.ok === true);
    const refusals = [resA, resB].filter(r => r.ok === false);
    assert.equal(successes.length, 1, 'only one concurrent talk may claim the last minute of credits');
    assert.equal(refusals.length, 1, 'the second concurrent talk must be refused');
    assert.equal(refusals[0]!.why, 'credits-exhausted', 'refused concurrent talk must report credits-exhausted');
    assert.equal(raceA.posts() + raceB.posts(), 1, 'only one provider session may be opened');
    assert.equal(ledger.balanceOf('member-race'), 0, 'balance must not go negative');
    assert.equal(ledger.heldOf('member-race'), 0.06, 'only one minute may be held');

    ctx.recorder.event('LIVE-EYES-MEMBER-CREDITS.C1', {
      reservedBeforeStart: true,
      endedBeforeUnfundedMinute: true,
      tenSecondBalanceAfterRefund: ledger.balanceOf('member-ten-sec'),
      concurrentSuccesses: successes.length,
      houseKeyLeaked: false,
    });
    return { ok: true };
  },
}];
