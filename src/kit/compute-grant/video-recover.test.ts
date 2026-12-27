import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recoveryFixture } from '../../ux-sim/sim-world/simkit/atelier-video-recover.js';
import { createSeatVideoRunner } from '../studio-mcp/runner-video.js';
import { recoverVideoOnSeat, videoJob } from './client.js';
import { holdMicros, usd } from './policy.js';

let fixture: ReturnType<typeof recoveryFixture> | undefined;
afterEach(() => { fixture?.close(); fixture = undefined; });

async function billed() {
  const f = fixture = recoveryFixture();
  const r = await f.run();
  expect(r).toMatchObject({ status: 502, body: { error: { message: 'poll-timeout' }, request_id: 'req' } });
  expect(f.cost()).toBe(holdMicros(f.policy.jobs[videoJob]!));
  expect(f.secretFree(r)).toBeTrue();
  return f;
}

test('one concurrent lookup and one retained result, including replay at the seat cap', async () => {
  const f = await billed();
  const before = f.ledger();
  const polls = f.calls.polls;
  f.calls.status = 'completed';
  const pair = await Promise.all([f.recover(), f.recover()]);
  expect(pair.map(r => r.status).sort()).toEqual([200, 202]);
  const success = pair.find(r => r.status === 200)!;
  expect(success.body.cost).toBe('$0.00');
  expect(success.body.output?.format).toBe('mp4');
  expect(success.body.output?.videoUrl).toContain('/v1/grant/files/');
  const replay = await f.recover();
  expect(replay).toEqual(success);
  expect(f.calls.polls).toBe(polls + 1);
  expect(f.calls.submits).toBe(1);
  expect(f.calls.uploads).toBe(1);
  expect(f.copies()).toBe(1);
  expect(f.ledger()).toEqual(before);
  expect(f.secretFree(pair, replay)).toBeTrue();
});

test('absent and foreign IDs are indistinguishable, revoked seats are stopped', async () => {
  const f = await billed();
  const polls = f.calls.polls;
  const unknown = await f.recover(f.owner, 'absent');
  expect(unknown).toEqual({ status: 404, body: { error: { code: 'not-found' } } });
  expect(await f.recover(f.other)).toEqual(unknown);
  f.store.revokeSeat(f.store.seatByToken(f.owner.token)!.grant_id, f.owner.seat);
  expect((await f.recover()).status).toBe(403);
  expect(f.calls.polls).toBe(polls);
});

test('settlement clock controls expiry', async () => {
  const f = await billed();
  f.advance(f.policy.recovery!.windowMs);
  expect(await f.recover()).toMatchObject({ status: 410, body: { error: { code: 'recover-expired' } } });
});

test('running stays pending until policy attempts are spent', async () => {
  const f = await billed();
  f.calls.status = 'in_progress';
  const before = f.calls.polls;
  const { maxAttempts } = f.policy.recovery!;
  for (let i = 0; i < maxAttempts; i++) {
    expect(await f.recover()).toEqual({ status: 202, body: { status: 'pending', request_id: 'req' } });
  }
  expect(await f.recover()).toMatchObject({ status: 429, body: { error: { code: 'recover-exhausted' } } });
  expect(f.calls.polls - before).toBe(maxAttempts);
});

test('provider failure is terminal and leaves the paid ledger intact', async () => {
  const f = await billed();
  const before = f.ledger();
  f.calls.status = 'failed';
  const r = await f.recover();
  expect(r).toMatchObject({ status: 502, body: { error: { code: 'run-failed' } } });
  expect(f.store.recovery(f.owner.seat, 'req')?.recover_state).toBe('failed');
  const polls = f.calls.polls;
  expect(await f.recover()).toEqual(r);
  expect(f.calls.polls).toBe(polls);
  expect(f.ledger()).toEqual(before);
  expect(f.secretFree(r)).toBeTrue();
});

test('a failed store claim refuses before provider I/O', async () => {
  const f = await billed();
  const polls = f.calls.polls;
  f.store.claimRecovery = () => { throw new Error('fixture store error'); };
  expect(await f.recover()).toEqual({ status: 503, body: { error: { code: 'unavailable' } } });
  expect(f.calls.polls).toBe(polls);
});

test('submit throttling creates no recoverable settlement', async () => {
  const f = fixture = recoveryFixture('submit');
  const r = await f.run();
  expect(r).toMatchObject({ status: 429, body: { error: { code: 'rate-limited' }, cost: usd(0) } });
  expect(r.body.request_id).toBeUndefined();
  expect(f.store.db.query('SELECT request_id FROM compute_grant_ledger WHERE recover_state IS NOT NULL').all()).toEqual([]);
  expect((await f.recover()).status).toBe(404);
});

test('adapter without resume never falls back to submit', async () => {
  const f = await billed();
  delete f.adapter.resume;
  expect(await f.recover()).toMatchObject({ status: 409, body: { error: { code: 'recover-unsupported' } } });
  expect(f.calls.submits).toBe(1);
});

test('runner preserves request_id and client finds the original seat and writes exclusively', async () => {
  const f = fixture = recoveryFixture();
  const seatsPath = join(f.root, 'seats.json');
  const imagePath = join(f.root, 'tour.png');
  writeFileSync(imagePath, Buffer.from(f.input.image_b64, 'base64'));
  writeFileSync(seatsPath, JSON.stringify({ seats: [f.owner] }));
  const runner = createSeatVideoRunner({ seatsPath, fetch: f.fetch });
  const result = await runner.run({ imagePath, outDir: f.root, seconds: f.input.seconds, prompt: f.input.prompt }, new AbortController().signal);
  expect(result).toEqual({ refused: 'engine-unavailable', request_id: 'req' });
  writeFileSync(seatsPath, JSON.stringify({ seats: [f.other, f.owner] }));
  writeFileSync(join(f.root, 'tour.mp4'), 'existing');
  f.calls.status = 'completed';
  const saved = await recoverVideoOnSeat({ seatsPath, requestId: 'req', outDir: f.root, fetch: f.fetch });
  expect(saved.ok).toBeTrue();
  if (saved.ok) {
    expect(readFileSync(saved.mp4Path, 'utf8')).toBe('fixture movie');
    expect(readFileSync(join(f.root, 'tour.mp4'), 'utf8')).toBe('existing');
  }
});

test('429 during recovery retries status only and leaves the request open', async () => {
  const f = await billed();
  const polls = f.calls.polls;
  expect((await f.recover()).status).toBe(202);
  expect(f.calls.polls).toBe(polls * 2);
  expect(f.store.recovery(f.owner.seat, 'req')?.recover_state).toBe('open');
  f.calls.status = 'completed';
  expect((await f.recover()).status).toBe(200);
  expect(f.calls.submits).toBe(1);
});

test('a lost recovery worker can be replaced, and its late completion cannot replace the kept link', async () => {
  const f = await billed();
  const leaseMs = f.policy.recovery!.pollLeaseMs;
  expect(Number.isSafeInteger(leaseMs)).toBeTrue(); // positiveInt in parseGrantPolicy
  const row = f.store.recovery(f.owner.seat, 'req')!;
  const start = Date.parse(row.created_at);
  expect(f.store.claimRecovery(row, start, start + leaseMs)).toBeTrue();
  const pollsBefore = f.calls.polls;
  expect((await f.recover()).status).toBe(202);
  expect(f.calls.polls).toBe(pollsBefore);
  f.advance(leaseMs);
  f.calls.status = 'completed';
  const result = await f.recover();
  expect(result.status).toBe(200);
  expect(f.calls.polls).toBe(pollsBefore + 1);
  expect(() => f.store.finishRecovery(row, 'failed')).toThrow();
  expect(await f.recover()).toEqual(result);
});

test('R1: transient 5xx, network error and adapter throw keep recovery open while explicit failure is terminal', async () => {
  const f = await billed();
  const before = f.ledger();
  f.calls.statusError = 503;
  const r503 = await f.recover();
  expect(r503.status).toBe(503);
  expect(f.store.recovery(f.owner.seat, 'req')?.recover_state).toBe('open');
  f.calls.statusError = new Error('network reset');
  const rNet = await f.recover();
  expect(rNet.status).toBe(503);
  expect(f.store.recovery(f.owner.seat, 'req')?.recover_state).toBe('open');
  const origResume = f.adapter.resume!;
  f.adapter.resume = async () => { throw new Error('unexpected adapter crash'); };
  const rCrash = await f.recover();
  expect(rCrash.status).toBe(503);
  expect(f.store.recovery(f.owner.seat, 'req')?.recover_state).toBe('open');
  expect(f.store.recovery(f.owner.seat, 'req')?.recover_attempts).toBe(3);
  f.adapter.resume = origResume;
  f.calls.statusError = undefined;
  f.calls.status = 'completed';
  const ok = await f.recover();
  expect(ok.status).toBe(200);
  expect(ok.body.cost).toBe('$0.00');
  expect(f.ledger()).toEqual(before);
  expect(f.secretFree(r503, rNet, rCrash, ok)).toBeTrue();
});

test('R1: repeated transient errors still stop at recover-exhausted', async () => {
  const f = await billed();
  f.calls.statusError = 503;
  const { maxAttempts } = f.policy.recovery!;
  for (let i = 0; i < maxAttempts; i++) {
    expect((await f.recover()).status).toBe(503);
  }
  expect(await f.recover()).toMatchObject({ status: 429, body: { error: { code: 'recover-exhausted' } } });
});

test('R2: files.keep exception releases the polling lock so the same request_id can recover next', async () => {
  const f = await billed();
  const before = f.ledger();
  const leaseMs = f.policy.recovery!.pollLeaseMs;
  const start = Date.parse(f.store.recovery(f.owner.seat, 'req')!.created_at);
  f.calls.status = 'completed';
  const origKeep = f.files.keep.bind(f.files);
  let observedLease: number | null | undefined;
  f.files.keep = async () => {
    observedLease = f.store.recovery(f.owner.seat, 'req')?.recover_until;
    throw new Error('disk full');
  };
  const failed = await f.recover();
  expect(failed).toEqual({ status: 503, body: { error: { code: 'unavailable' } } });
  expect(observedLease).toBe(start + leaseMs);
  const rowAfter = f.store.recovery(f.owner.seat, 'req');
  expect(rowAfter?.recover_state).toBe('open');
  expect(rowAfter?.recover_until).toBeNull();
  f.files.keep = origKeep;
  const ok = await f.recover();
  expect(ok.status).toBe(200);
  expect(ok.body.cost).toBe('$0.00');
  expect(f.ledger()).toEqual(before);
});

test('R2: stale polling row past policy lease is reclaimed via CAS while active lease stays single-flight', async () => {
  const f = await billed();
  const leaseMs = f.policy.recovery!.pollLeaseMs;
  expect(Number.isSafeInteger(leaseMs)).toBeTrue(); // positiveInt in parseGrantPolicy
  const row = f.store.recovery(f.owner.seat, 'req')!;
  const start = Date.parse(row.created_at);
  f.calls.status = 'completed';
  const pollsBefore = f.calls.polls;
  // Simulate a crashed process leaving a polling row with an active lease.
  f.store.db.query(`UPDATE compute_grant_ledger SET recover_state='polling', recover_attempts=1, recover_until=? WHERE entry_id=?`)
    .run(start + leaseMs, row.entry_id);
  f.advance(leaseMs - 1);
  expect(await f.recover()).toEqual({ status: 202, body: { status: 'pending', request_id: 'req' } });
  expect(f.calls.polls).toBe(pollsBefore);
  // Once the policy lease expires, recover reclaims via CAS and succeeds.
  f.advance(1);
  const ok = await f.recover();
  expect(ok.status).toBe(200);
  expect(f.calls.polls).toBe(pollsBefore + 1);
  expect(f.store.recovery(f.owner.seat, 'req')?.recover_state).toBe('recovered');
});

test('404 recovery refusal codes are preserved through recoverVideoOnSeat and runner-video while 404 not-found falls through', async () => {
  const f = await billed();
  const foreign = { ...f.owner, seat: 'foreign-seat', token: 'foreign-token' };
  const seatsPath = join(f.root, 'seats.json');
  writeFileSync(seatsPath, JSON.stringify({ seats: [foreign, f.owner] }));
  for (const code of ['recover-exhausted', 'recover-unsupported', 'recover-expired', 'recover-failed', 'recover-future']) {
    const fetch404: typeof fetch = Object.assign(async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const auth = new Headers(init?.headers).get('authorization');
      if (auth === `Bearer ${foreign.token}`) return Response.json({ error: { code: 'not-found' } }, { status: 404 });
      return Response.json({ error: { code } }, { status: 404 });
    }, { preconnect: fetch.preconnect });
    const clientResult = await recoverVideoOnSeat({ seatsPath, requestId: 'req', outDir: f.root, fetch: fetch404 });
    expect(clientResult).toEqual({ ok: false, refusal: code, requestId: 'req' });
    const runner = createSeatVideoRunner({ seatsPath, fetch: fetch404 });
    expect(await runner.recover({ requestId: 'req', outDir: f.root })).toEqual({ refused: code, request_id: 'req' });
  }
});
