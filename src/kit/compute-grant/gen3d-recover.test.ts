import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FAKE_MESHY_GLB, FAKE_MESHY_JPEG, FAKE_MESHY_KEY, fakeMeshy, gen3dRecoveryFixture,
} from '../../ux-sim/sim-world/simkit/atelier-gen3d-recover.js';
import { createSeatGen3dRunner } from '../studio-mcp/runner-seat.js';
import { recoverGen3dOnSeat, runGen3dOnSeat } from './client.js';
import { holdMicros, parseGrantPolicy, usd } from './policy.js';
import { meshyAdapter } from './providers.js';
import { makeGrantRelay } from './relay.js';

let fixture: ReturnType<typeof gen3dRecoveryFixture> | undefined;
afterEach(() => { fixture?.close(); fixture = undefined; });

async function billed(job: 'image-to-3d-meshy' | 'text-to-3d' = 'image-to-3d-meshy') {
  const f = fixture = gen3dRecoveryFixture({ job });
  const r = await f.run();
  expect(r).toMatchObject({
    status: 502,
    body: { error: { code: 'run-failed', message: 'poll-timeout' }, request_id: '0193a1b2-task-0001' },
  });
  expect(f.cost()).toBe(holdMicros(f.spec));
  expect(f.meshy.calls.creates).toBe(1);
  expect(f.secretFree(r)).toBeTrue();
  return f;
}

test('Meshy deadline timeout keeps request_id, concurrent recover keeps one GLB at zero added cost, replay reuses it', async () => {
  const f = await billed('image-to-3d-meshy');
  const before = f.ledger();
  const polls = f.meshy.calls.polls;
  f.meshy.state.finish = 'SUCCEEDED';
  const pair = await Promise.all([f.recover(), f.recover()]);
  expect(pair.map((r) => r.status).sort()).toEqual([200, 202]);
  const success = pair.find((r) => r.status === 200)!;
  expect(success.body.cost).toBe(usd(0));
  expect(success.body.output?.format).toBe('glb');
  expect(success.body.output?.modelUrl).toContain('/v1/grant/files/');
  expect(success.body.output?.thumbnailUrl).toContain('preview.png');
  expect(success.body.output?.requestId).toBe('0193a1b2-task-0001');
  const replay = await f.recover();
  expect(replay).toEqual(success);
  expect(f.meshy.calls.polls).toBe(polls + 1);
  expect(f.meshy.calls.creates).toBe(1);
  expect(f.copies()).toBe(1);
  expect(f.ledger()).toEqual(before);
  expect(f.cost()).toBe(f.price);
  expect(f.secretFree(pair, replay)).toBeTrue();
  const dl = await f.fetch(success.body.output!.modelUrl!, { headers: { authorization: `Bearer ${f.owner.token}` } });
  expect(dl.status).toBe(200);
  expect(Buffer.compare(Buffer.from(await dl.arrayBuffer()), FAKE_MESHY_GLB)).toBe(0);
});

test('text-to-3d Meshy job recovers through the v2 status endpoint at zero added cost', async () => {
  const f = await billed('text-to-3d');
  const before = f.ledger();
  f.meshy.state.finish = 'SUCCEEDED';
  const ok = await f.recover();
  expect(ok.status).toBe(200);
  expect(ok.body.cost).toBe(usd(0));
  expect(ok.body.output?.format).toBe('glb');
  expect(ok.body.output?.modelUrl).toContain('/v1/grant/files/');
  expect(f.meshy.calls.creates).toBe(1);
  expect(f.ledger()).toEqual(before);
});

test('still running answers 202 pending (PENDING and IN_PROGRESS) until policy maxAttempts, then 429 recover-exhausted', async () => {
  const f = await billed();
  const before = f.meshy.calls.polls;
  const { maxAttempts } = f.policy.recovery!;
  f.meshy.state.finish = 'PENDING';
  expect(await f.recover()).toEqual({ status: 202, body: { status: 'pending', request_id: '0193a1b2-task-0001' } });
  f.meshy.state.finish = 'IN_PROGRESS';
  for (let i = 1; i < maxAttempts; i++) {
    expect(await f.recover()).toEqual({ status: 202, body: { status: 'pending', request_id: '0193a1b2-task-0001' } });
  }
  expect(await f.recover()).toMatchObject({ status: 429, body: { error: { code: 'recover-exhausted' } } });
  expect(f.meshy.calls.polls - before).toBe(maxAttempts);
  expect(f.meshy.calls.creates).toBe(1);
});

for (const terminal of ['FAILED', 'CANCELED', 'EXPIRED'] as const) {
  test(`Meshy terminal ${terminal} answers 502 run-failed, caches failure, keeps ledger intact and masks key`, async () => {
    const f = await billed();
    const before = f.ledger();
    f.meshy.state.finish = terminal;
    const r = await f.recover();
    expect(r).toMatchObject({ status: 502, body: { error: { code: 'run-failed' } } });
    expect(f.store.recovery(f.owner.seat, '0193a1b2-task-0001')?.recover_state).toBe('failed');
    const polls = f.meshy.calls.polls;
    expect(await f.recover()).toEqual(r);
    expect(f.meshy.calls.polls).toBe(polls);
    expect(f.meshy.calls.creates).toBe(1);
    expect(f.ledger()).toEqual(before);
    expect(f.secretFree(r)).toBeTrue();
  });
}

test('foreign seat and unknown taskId both answer 404 not-found; revoked seat answers 403 without polling Meshy', async () => {
  const f = await billed();
  const polls = f.meshy.calls.polls;
  const unknown = await f.recover(f.owner, '0193a1b2-absent-9999');
  expect(unknown).toEqual({ status: 404, body: { error: { code: 'not-found' } } });
  expect(await f.recover(f.other)).toEqual(unknown);
  f.store.revokeSeat(f.grant.id, f.owner.seat);
  expect((await f.recover()).status).toBe(403);
  expect(f.meshy.calls.polls).toBe(polls);
});

test('outside recovery window answers 410 recover-expired without polling Meshy', async () => {
  const f = await billed();
  const polls = f.meshy.calls.polls;
  f.advance(f.policy.recovery!.windowMs);
  expect(await f.recover()).toMatchObject({ status: 410, body: { error: { code: 'recover-expired' } } });
  expect(f.meshy.calls.polls).toBe(polls);
});

test('a stopped paid Meshy run keeps its task id and recovery record', async () => {
  const f = fixture = gen3dRecoveryFixture();
  const meshy = fakeMeshy({ key: FAKE_MESHY_KEY, finish: 'never', pollsUntilDone: 1 });
  let clock = f.now();
  const ac = new AbortController();
  const inner = meshyAdapter({
    fetch: meshy.fetch,
    sleep: async () => { ac.abort(); },
    now: () => clock,
    pollMs: 1000,
    apiBase: 'https://api.meshy.test',
  });
  const direct = await inner.run(f.spec, {
    key: FAKE_MESHY_KEY,
    jobRef: 'job_stop_1',
    deadlineMs: clock + f.spec.maxSeconds * 1000,
    signal: ac.signal,
    input: f.input,
  });
  expect(direct).toMatchObject({ ok: false, detail: 'poll-timeout', costMicros: f.price });
  expect(direct.output.requestId).toBe('0193a1b2-task-0001');

  // The relay persists the paid task for recovery.
  const ac2 = new AbortController();
  const relayMeshy = fakeMeshy({ key: FAKE_MESHY_KEY, finish: 'never', pollsUntilDone: 1 });
  const stopAdapter = meshyAdapter({
    fetch: relayMeshy.fetch,
    sleep: async () => { ac2.abort(); },
    now: () => clock,
    pollMs: 1000,
    apiBase: 'https://api.meshy.test',
  });
  const stopRelay = makeGrantRelay({
    store: f.store,
    files: f.files,
    policy: () => f.policy,
    adapters: {
      meshy: {
        ...stopAdapter,
        run: (job, ctx) => stopAdapter.run(job, { ...ctx, signal: ac2.signal }),
      },
    },
    peer: () => 'fixture',
    now: () => clock,
    keyFor: async () => FAKE_MESHY_KEY,
    record: () => {},
  });
  const res = await stopRelay.handle(new Request('https://relay.test/v1/grant/run', {
    method: 'POST',
    headers: { authorization: `Bearer ${f.owner.token}` },
    body: JSON.stringify({ job: f.job, input: f.input }),
  }));
  const body = await res.json() as { request_id?: string; error?: { message?: string } };
  expect(res.status).toBe(502);
  expect(body.error?.message).toBe('poll-timeout');
  expect(body.request_id).toBe('0193a1b2-task-0001');
  expect(f.store.db.query('SELECT request_id, recover_state FROM compute_grant_ledger WHERE recover_state IS NOT NULL').all()).toEqual([{ request_id: '0193a1b2-task-0001', recover_state: 'open' }]);
  const rec = await stopRelay.handle(new Request('https://relay.test/v1/grant/recover', {
    method: 'POST',
    headers: { authorization: `Bearer ${f.owner.token}` },
    body: JSON.stringify({ request_id: '0193a1b2-task-0001' }),
  }));
  expect(rec.status).toBe(202);
});

test('transient 429 and 503 during Meshy resume leave recovery open and succeed next at zero added cost', async () => {
  const f = await billed();
  const before = f.ledger();
  f.meshy.state.statusError = 429;
  expect(await f.recover()).toEqual({ status: 202, body: { status: 'pending', request_id: '0193a1b2-task-0001' } });
  expect(f.store.recovery(f.owner.seat, '0193a1b2-task-0001')?.recover_state).toBe('open');
  f.meshy.state.statusError = 503;
  expect((await f.recover()).status).toBe(503);
  expect(f.store.recovery(f.owner.seat, '0193a1b2-task-0001')?.recover_state).toBe('open');
  f.meshy.state.statusError = undefined;
  f.meshy.state.finish = 'SUCCEEDED';
  const ok = await f.recover();
  expect(ok.status).toBe(200);
  expect(ok.body.cost).toBe(usd(0));
  expect(f.meshy.calls.creates).toBe(1);
  expect(f.ledger()).toEqual(before);
  expect(f.secretFree(ok)).toBeTrue();
});

test('client runGen3dOnSeat & recoverGen3dOnSeat and runner-seat preserve request_id and write GLB exclusively', async () => {
  const f = fixture = gen3dRecoveryFixture();
  const seatsPath = join(f.root, 'seats.json');
  const photo = join(f.root, 'chair.jpg');
  writeFileSync(photo, FAKE_MESHY_JPEG);
  writeFileSync(seatsPath, JSON.stringify({ seats: [f.owner] }));
  const runner = createSeatGen3dRunner({ seatsPath, fetch: f.fetch, now: f.now });
  const timedOut = await runner.run({ image_path: photo, quality: 'preview', out_dir: f.root }, new AbortController().signal);
  expect(timedOut).toEqual({ refused: 'engine-unavailable', request_id: '0193a1b2-task-0001' });

  // Pending via runner.recover maps to recover-pending and preserves request_id.
  expect(await runner.recover({ requestId: '0193a1b2-task-0001', outDir: f.root }))
    .toEqual({ refused: 'recover-pending', request_id: '0193a1b2-task-0001' });

  // Recover on a seats file listing [other, owner] skips 404 on other, writes exclusively without overwriting model.glb.
  writeFileSync(seatsPath, JSON.stringify({ seats: [f.other, f.owner] }));
  writeFileSync(join(f.root, 'model.glb'), 'existing');
  f.meshy.state.finish = 'SUCCEEDED';
  const saved = await recoverGen3dOnSeat({ seatsPath, requestId: '0193a1b2-task-0001', outDir: f.root, fetch: f.fetch });
  expect(saved.ok).toBeTrue();
  if (saved.ok) {
    expect(Buffer.compare(readFileSync(saved.glbPath), FAKE_MESHY_GLB)).toBe(0);
    expect(readFileSync(join(f.root, 'model.glb'), 'utf8')).toBe('existing');
  }
  const runViaClient = await runGen3dOnSeat({
    seatsPath, imagePath: photo, job: f.job, outDir: f.root, fetch: f.fetch, now: f.now,
  });
  expect(runViaClient).toMatchObject({ ok: false, refusal: 'no-credit' });
  expect(f.meshy.calls.creates).toBe(1);
});

test('a finished model over the download cap keeps its number: after the cap is raised the same model arrives, paid once', async () => {
  const f = fixture = gen3dRecoveryFixture({ finish: 'SUCCEEDED' });
  const cap = f.policy.files.maxBytes;
  f.policy.files.maxBytes = 10;
  const lost = await f.run();
  expect(lost).toMatchObject({ status: 200, body: { ok: true, request_id: '0193a1b2-task-0001', output: { fileStatus: 'unavailable' } } });
  const before = f.ledger();
  expect((await f.recover()).status).toBe(503); // still too large: the row stays open, nothing is charged
  f.policy.files.maxBytes = cap;
  const got = await f.recover();
  expect(got.status).toBe(200);
  expect(got.body.cost).toBe(usd(0));
  expect(got.body.output?.modelUrl).toContain('/v1/grant/files/');
  expect(f.meshy.calls.creates).toBe(1);
  expect(f.ledger()).toEqual(before);
  expect(f.cost()).toBe(f.price);
  expect((await f.recover(f.other)).status).toBe(404);
});

test('the device is told the number of a paid model it did not get, and no number when the file arrived', async () => {
  const f = fixture = gen3dRecoveryFixture({ finish: 'SUCCEEDED' });
  const seatsPath = join(f.root, 'seats.json');
  const imagePath = join(f.root, 'photo.jpg');
  writeFileSync(seatsPath, JSON.stringify({ seats: [f.owner] }));
  writeFileSync(imagePath, FAKE_MESHY_JPEG);
  const cap = f.policy.files.maxBytes;
  f.policy.files.maxBytes = 10;
  const lost = await runGen3dOnSeat({ seatsPath, imagePath, job: f.job, outDir: f.root, fetch: f.fetch, now: f.now });
  expect(lost).toMatchObject({ ok: false, refusal: 'engine-unavailable', requestId: '0193a1b2-task-0001' });
  f.policy.files.maxBytes = cap;
  const got = await recoverGen3dOnSeat({ seatsPath, requestId: '0193a1b2-task-0001', outDir: f.root, fetch: f.fetch });
  expect(got.ok).toBeTrue();
  expect(f.meshy.calls.creates).toBe(1);
});

test('a model that arrived does not say it was lost', async () => {
  const f = fixture = gen3dRecoveryFixture({ finish: 'SUCCEEDED' });
  const r = await f.run();
  expect(r.body.output?.fileStatus).toBe('kept');
  expect(r.body.request_id).toBeUndefined();
});

test('the shipped photo job asks Meshy for a fine model of a bounded size, with its bump and shine pictures', () => {
  const f = fixture = gen3dRecoveryFixture();
  expect(f.policy.jobs['image-to-3d-meshy']).toMatchObject({ meshyMaxFaces: 300_000, meshyPbr: true, meshyTextureResolution: '4k' });
});

test('a wrong quality value in the policy is refused at load, not at the paid call', () => {
  const job = { provider: 'meshy', meshy_task: 'image-to-3d', image: 'meshy-7.5', max_seconds: 60, usd_per_run: 0.6, output_fields: ['taskId'] };
  expect(() => parseGrantPolicy({ jobs: { photo: { ...job, meshy_texture_resolution: '16k' } } })).toThrow('meshy_texture_resolution');
  expect(() => parseGrantPolicy({ jobs: { photo: { ...job, meshy_pbr: 'yes' } } })).toThrow('meshy_pbr');
});

test('404 recovery refusal codes are preserved through recoverGen3dOnSeat and runner-seat while 404 not-found falls through', async () => {
  const f = fixture = gen3dRecoveryFixture();
  const foreign = { ...f.owner, seat: 'foreign-seat', token: 'foreign-token' };
  const seatsPath = join(f.root, 'seats.json');
  writeFileSync(seatsPath, JSON.stringify({ seats: [foreign, f.owner] }));
  for (const code of ['recover-exhausted', 'recover-unsupported', 'recover-expired', 'recover-failed', 'recover-future']) {
    const fetch404: typeof fetch = Object.assign(async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const auth = new Headers(init?.headers).get('authorization');
      if (auth === `Bearer ${foreign.token}`) return Response.json({ error: { code: 'not-found' } }, { status: 404 });
      return Response.json({ error: { code } }, { status: 404 });
    }, { preconnect: fetch.preconnect });
    const clientResult = await recoverGen3dOnSeat({ seatsPath, requestId: '0193a1b2-task-0001', outDir: f.root, fetch: fetch404 });
    expect(clientResult).toEqual({ ok: false, refusal: code, requestId: '0193a1b2-task-0001' });
    const runner = createSeatGen3dRunner({ seatsPath, fetch: fetch404 });
    expect(await runner.recover({ requestId: '0193a1b2-task-0001', outDir: f.root })).toEqual({ refused: code, request_id: '0193a1b2-task-0001' });
  }
});
