// SIM-WORLD op-channel · OP-QUEUE-LANES (SEAT-QUEUE-PRIORITY-LANES · 대표 11-30 05:3x «메시지 막힘 근본원인 · Bloom 4·5»).
// Live root cause: seat-state/OP/evidence/20261130/OP-QUEUE-ROOT.md. In 7 h, OP ran 64 turns that each started within
// 1 s of the previous one. The steward's «10-min digest» rode every one of those boundaries, so info (67%) filled every
// bundle and requests waited 9–12 min (p50). 20 of 37 mails that had already steered into a running turn came back as
// a second notice turn. This scene replays that busy chain with the REAL queue (clock seam), the REAL notice producer
// (live steward verdict from the shipped steward-mail.yaml), and the REAL finish-first OP batch. Each run covers five
// seeds (ctx.seed … ctx.seed+4); `--engine both` covers two engines. Expectations are literals (rule 11).
//   L1 crown mid-chain → steer-now in the same turn · the steered mail never comes back as a notice turn
//   L2 request mid-chain → held mid-turn · first in the bundle at the next turn boundary · no digest row ahead of it
//   L3 20 info mails during the chain → 0 turns opened before the window · then ONE bundle with all 20 · queue 0
//   L4 repeats (same sender ⊕ same pr, or identical body) → folded into one digest line · the older rows absorbed
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createChildNoticeProducers, type SeatMessageNoticeInput } from '../../../tui/core/notice-producers.js';
import { queuedNoticesMatching } from '../../../tui/core/queued-notice-match.js';
import { createQueueFinishFirst, midTurnMailAction } from '../../../tui/queue-finish-first.js';
import { readStewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const T0 = Date.parse('2026-11-30T03:00:00+09:00');
/** The steward window from the shipped steward-mail.yaml (`digestMinutes`) — the scene follows the policy, not a copy. */
const TEN_MIN = readStewardMailPolicy().digestMs;

/** Seeded integer in [lo, hi] (the kernel's ctx.random is seeded per seed · world · scenario · engine). */
const pick = (rnd: () => number, lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));

function opSeat(start: number) {
  let t = start;
  const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {}, now: () => t });
  const producers = createChildNoticeProducers(queue);
  const policy = readStewardMailPolicy();
  const ff = createQueueFinishFirst({ now: () => t, opBatch: true, opBatchActionMaxMs: policy.lanes.p1JoinWithinMs });
  let nextId = 1;
  const mail = (fields: Partial<SeatMessageNoticeInput> & { sender: string; body: string }) => {
    const id = nextId++;
    const item = producers.seatMessageArrived({ id, recipient: 'OP', createdAt: new Date(t).toISOString(), ...fields });
    return { id, item };
  };
  const info = (n: number, salt: string) => mail({ sender: `HAND-${(n % 9) + 1}`, kind: 'report', intent: 'info', body: `${salt} progress ${n}`, refs: [`pr:${41000 + n}`] });
  return { queue, producers, policy, ff, mail, info, now: () => t, advance: (ms: number) => { t += ms; } };
}

const drainedIds = (drain: ReturnType<ReturnType<typeof createNextTuiQueue>['drainNotices']>): number[] =>
  drain.kind === 'notices' ? drain.notices.flatMap((n) => (n.msgId === undefined ? [] : [n.msgId])) : [];

/** L1 — a crown directive lands while the autopilot chain runs: steer now; never a second notice turn. */
function crownScene(seed: number, rnd: () => number): SimWorldScenarioOutcome | Record<string, unknown> {
  const s = opSeat(T0 + seed * 1_000);
  const before = pick(rnd, 4, 24);
  const others: number[] = [];
  for (let i = 0; i < before; i += 1) others.push(s.info(i, `s${seed}`).id);
  const crown = s.mail({ sender: 'CLAUDE-OP', kind: 'request', intent: 'request', crownDirective: `CD-${seed}`, body: `crown seed ${seed}: quick surgery now` });
  const after = pick(rnd, 0, 8);
  for (let i = 0; i < after; i += 1) others.push(s.info(100 + i, `s${seed}`).id);
  const row = s.queue.logicalItems.find((item) => item.msgId === crown.id);
  if (!row) return fail('crown-not-queued', `seed ${seed}`);
  if (row.digestWindowMs !== undefined || row.passive === true) return fail('crown-windowed', `seed ${seed}: ${JSON.stringify(row)}`);
  const action = midTurnMailAction(row, s.ff.classify(row), s.ff.holding(), s.now());
  if (action.kind !== 'steer-now') return fail('crown-not-steered', `seed ${seed}: ${JSON.stringify(action)}`);
  // The old lookup read only the physical slot heads: was the crown a head?
  const headOnly = s.queue.items.some((item) => item.msgId === crown.id);
  // steer applied → the same lookup the TUI uses now
  const carried = queuedNoticesMatching(s.queue, { source: 'seat-mail', msgId: crown.id });
  if (carried.length !== 1) return fail('steered-not-found', `seed ${seed}: ${carried.length}`);
  s.queue.cancel(carried[0]!.id, 'mid-turn-carried');
  s.advance(TEN_MIN);
  const all = drainedIds(s.queue.drainNotices());
  if (all.includes(crown.id)) return fail('crown-delivered-twice', `seed ${seed}`);
  if (JSON.stringify([...all].sort((a, b) => a - b)) !== JSON.stringify(others)) return fail('others-lost', `seed ${seed}: ${all.length} of ${others.length}`);
  return { seed, queuedAround: before + after, oldLookupWouldMiss: !headOnly };
}

/** L2 — a request lands mid-turn while digest rows wait: held mid-turn · first at the next turn boundary. */
function requestScene(seed: number, rnd: () => number): SimWorldScenarioOutcome | Record<string, unknown> {
  const s = opSeat(T0 + seed * 2_000);
  const turnMs = pick(rnd, 60, 400) * 1_000;
  const infos = pick(rnd, 3, 15);
  for (let i = 0; i < infos; i += 1) s.info(i, `r${seed}`);
  s.advance(pick(rnd, 1, Math.floor(turnMs / 1_000) - 1) * 1_000);
  const reqAt = s.now();
  const req = s.mail({ sender: 'TC', kind: 'request', intent: 'request', body: `seed ${seed}: pick the land order for #40900–#40910`, refs: ['pr:40900'] });
  const row = s.queue.logicalItems.find((item) => item.msgId === req.id)!;
  if (row.digestWindowMs !== undefined) return fail('request-windowed', `seed ${seed}`);
  const mid = midTurnMailAction(row, s.ff.classify(row), s.ff.holding(), s.now());
  if (mid.kind !== 'held') return fail('request-mid-turn', `seed ${seed}: ${JSON.stringify(mid)}`);
  s.advance(1_000); // the turn ends · the autopilot continuation is due (open work)
  s.ff.noteTurnEnd({ workInProgress: true });
  s.queue.setSeatIdle(true);
  const verdict = s.ff.decide(s.queue.logicalItems);
  if (verdict.kind !== 'release') return fail('request-not-at-boundary', `seed ${seed}: ${JSON.stringify(verdict)}`);
  const bundle = drainedIds(s.queue.drainNotices());
  if (JSON.stringify(bundle) !== JSON.stringify([req.id])) return fail('request-bundle', `seed ${seed}: ${JSON.stringify(bundle)} (want only #${req.id})`);
  if (s.queue.count !== infos) return fail('digest-rows-left', `seed ${seed}: ${s.queue.count} of ${infos}`);
  return { seed, turnMs, requestWaitedMs: s.now() - reqAt, digestRowsKept: infos };
}

/** L3 — 20 info mails over a busy chain of 1-s boundaries: no turn before the window · then ONE bundle · queue 0. */
function infoScene(seed: number, rnd: () => number): SimWorldScenarioOutcome | Record<string, unknown> {
  const s = opSeat(T0 + seed * 3_000);
  let boundariesWithInfo = 0;
  let turnsOpened = 0;
  let sent = 0;
  const first = s.now();
  while (s.now() - first < TEN_MIN) {
    const turnMs = pick(rnd, 30, 120) * 1_000;
    // mails arrive during the running turn (the first 20 only)
    const burst = Math.min(20 - sent, pick(rnd, 0, 5));
    for (let i = 0; i < burst && s.now() - first < 5 * 60_000; i += 1) { s.info(sent, `i${seed}`); sent += 1; }
    s.advance(turnMs);
    // turn boundary: the seat is idle for one second
    s.queue.setSeatIdle(true);
    if (s.queue.count > 0) boundariesWithInfo += 1;
    if (s.now() - first < TEN_MIN && s.queue.autoDispatchCount > 0) turnsOpened += 1;
    s.advance(1_000);
    s.queue.setSeatIdle(false);
  }
  while (sent < 20) { s.info(sent, `i${seed}`); sent += 1; }
  if (turnsOpened !== 0) return fail('info-opened-turns', `seed ${seed}: ${turnsOpened} turn(s) before the window`);
  s.advance(TEN_MIN);
  const bundle = drainedIds(s.queue.drainNotices());
  if (bundle.length !== 20) return fail('info-one-bundle', `seed ${seed}: bundle ${bundle.length} of 20`);
  if (s.queue.count !== 0) return fail('info-queue-left', `seed ${seed}: ${s.queue.count}`);
  if (s.queue.drainNotices().kind !== 'none') return fail('info-second-bundle', `seed ${seed}`);
  // Under the old rule every one of these boundaries had a ripe passive row (seat idle) → one bundle turn each.
  return { seed, boundariesWithInfoQueued: boundariesWithInfo, digestTurns: 1 };
}

/** L4 — repeats fold: HAND-3 × pr:40001 three times (new bodies) · HAND-4 the same body twice · one distinct. */
function repeatScene(seed: number, rnd: () => number): SimWorldScenarioOutcome | Record<string, unknown> {
  const s = opSeat(T0 + seed * 4_000);
  const pr = s.mail({ sender: 'HAND-3', kind: 'status', intent: 'info', body: `seed ${seed} pr 40001 pregate running`, refs: ['pr:40001'] }).id;
  s.advance(pick(rnd, 10, 120) * 1_000);
  const pr2 = s.mail({ sender: 'HAND-3', kind: 'status', intent: 'info', body: `seed ${seed} pr 40001 pregate 50%`, refs: ['pr:40001'] }).id;
  const same = s.mail({ sender: 'HAND-4', kind: 'report', intent: 'info', body: `seed ${seed} board unchanged` }).id;
  s.advance(pick(rnd, 10, 120) * 1_000);
  const pr3 = s.mail({ sender: 'HAND-3', kind: 'status', intent: 'info', body: `seed ${seed} pr 40001 pregate PASS`, refs: ['pr:40001'] }).id;
  const same2 = s.mail({ sender: 'HAND-4', kind: 'report', intent: 'info', body: `seed ${seed} board unchanged` }).id;
  const other = s.mail({ sender: 'HAND-5', kind: 'status', intent: 'info', body: `seed ${seed} pr 40002 opened`, refs: ['pr:40002'] }).id;
  s.advance(TEN_MIN);
  const bundle = drainedIds(s.queue.drainNotices());
  const want = [pr3, same2, other];
  if (JSON.stringify(bundle) !== JSON.stringify(want)) return fail('repeat-fold', `seed ${seed}: bundle ${JSON.stringify(bundle)} want ${JSON.stringify(want)} (folded ${pr},${pr2},${same})`);
  return { seed, folded: 3, kept: 3 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-QUEUE-LANES',
  title: 'OP busy chain: a crown steers in the same turn and never comes back · a request joins the next turn boundary first · 20 info mails open no turn and leave as ONE digest · repeats fold to one line (5 seeds)',
  async run(ctx) {
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < 5; i += 1) {
      const seed = ctx.seed + i;
      for (const scene of [crownScene, requestScene, infoScene, repeatScene]) {
        const out = scene(seed, ctx.random);
        if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
        rows.push({ scene: scene.name, ...out });
      }
    }
    ctx.recorder.event('op-channel:queue-lanes', { engine: ctx.engine, seeds: [ctx.seed, ctx.seed + 4], rows });
    return { ok: true };
  },
}];
