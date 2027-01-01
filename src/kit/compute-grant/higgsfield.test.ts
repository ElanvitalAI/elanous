import { throttledVideo } from '../../ux-sim/sim-world/simkit/atelier-video-recover.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runVideoOnSeat, seatsFile } from './client.js';
import { relayVideo } from '../../ux-sim/sim-world/desktop/grant-provider-adapter-standard.js';
import raw from '../../../graphs/policies/compute-grant.yaml';
import { runVideoSeat, secondAdmission } from '../../ux-sim/sim-world/simkit/atelier-grant-higgsfield-video.js';
import { loadHiggsfieldPolicy } from '../higgsfield/auth.js';
import { higgsfieldAdapter } from './providers.js';
import { holdMicros, parseGrantPolicy, usd } from './policy.js';

const id = 'image-to-video-higgsfield';
const policy = parseGrantPolicy(raw);
const job = policy.jobs[id]!;

test('relay declares a runnable fixed-price video job and keeps its video link', () => {
  expect(job?.provider).toBe('higgsfield');
  expect(job.image).toBeTruthy();
  expect(job.usdPerRun).toBe(0.40); // 480P, 10 s at the documented $0.04 per second
  expect(policy.files.keep[id]).toBe('videoUrl');
});

const api = loadHiggsfieldPolicy();
const key = 'fake-video-key-for-echo-tests';
const input = { image_b64: 'iVBORw0KGgo=', prompt: 'Slow pan', seconds: api.seatVideo.defaultSeconds };
const ctx = { key, jobRef: 'fixture', deadlineMs: job.maxSeconds * 1000, input };

test('signed PUT has no key, submit uses policy, polling returns only the three seat fields', async () => {
  const calls: string[] = [];
  const headers: boolean[] = [];
  const base = 'https://provider.test';
  const status = api.statusPrefix + 'req' + api.statusSuffix;
  let payload: unknown;
  const adapter = higgsfieldAdapter({ apiBase: base, now: () => 0, fetch: async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(init.method + ' ' + path);
    const auth = new Headers(init.headers).get('authorization');
    headers.push(path === '/put' ? auth === null : auth === 'Key ' + key);
    if (path === api.uploadPath) return Response.json({ upload_url: base + '/put', public_url: base + '/photo' });
    if (path === '/put' && init.body instanceof Blob && init.body.type === 'image/png') return new Response(null);
    if (path === api.seatVideo.path) {
      payload = JSON.parse(String(init.body));
      return Response.json({ request_id: 'req', status_url: base + status, status: 'queued' });
    }
    if (path === status) return Response.json({ status: 'completed', video: { url: base + '/movie' }, extra: key });
    throw new Error(key);
  } });
  const r = await adapter.run(job, ctx);
  expect(JSON.stringify(r).includes(key)).toBe(false);
  expect(r.output).toEqual({ requestId: 'req', videoUrl: base + '/movie', format: 'mp4' });
  expect(input.seconds).toBe(10);
  expect(r).toMatchObject({ ok: true, costMicros: 400_000 });
  expect(r.costMicros).toBe(holdMicros(job));
  expect(calls).toEqual(['POST ' + api.uploadPath, 'PUT /put', 'POST ' + api.seatVideo.path, 'GET ' + status]);
  expect(headers.every(Boolean)).toBe(true);
  expect(payload).toEqual({ image_url: base + '/photo', prompt: input.prompt, duration: input.seconds, resolution: api.seatVideo.resolution });

  const legacy = { ...job };
  delete legacy.durations;
  expect(await adapter.run(legacy, { ...ctx, input: { ...input, seconds: 15 } }))
    .toMatchObject({ ok: false, detail: 'unsupported-input' });
  delete legacy.usdPerSecond;
  expect(await adapter.run(legacy, { ...ctx, input: { ...input, seconds: 15 } }))
    .toMatchObject({ ok: true, costMicros: holdMicros(job) });
  expect(payload).toMatchObject({ duration: 15 });
});

test('15 seconds exceeds the fixed hold and must stop before upload', async () => {
  let calls = 0;
  const adapter = higgsfieldAdapter({ now: () => 0, fetch: async () => { calls++; return new Response(null, { status: 422 }); } });
  const result = await adapter.run(job, { ...ctx, input: { ...input, seconds: 15 } });
  expect(calls).toBe(0);
  expect(result).toMatchObject({ ok: false, costMicros: 0, detail: 'unsupported-input' });
  expect(job.usdPerSecond).toBe(0.04);
});

test('invalid duration, prompt, signature, base64 or decoded size never reaches HTTP', async () => {
  let calls = 0;
  const adapter = higgsfieldAdapter({ now: () => 0, fetch: async () => { calls++; throw new Error(key); } });
  for (const patch of [{ seconds: 12 }, { prompt: ' ' }, { image_b64: 'YWJj' }, { image_b64: input.image_b64 + '!' },
    { image_b64: Buffer.concat([Buffer.from(input.image_b64, 'base64'), Buffer.alloc(job.maxImageBytes!)]).toString('base64') }]) {
    expect(await adapter.run(job, { ...ctx, input: { ...input, ...patch } })).toMatchObject({ ok: false, costMicros: 0, detail: 'unsupported-input' });
  }
  expect(await adapter.run(job, { ...ctx, deadlineMs: 0, input: { ...input, seconds: 15 } })).toMatchObject({ ok: false, costMicros: 0, detail: 'unsupported-input' });
  expect(await adapter.run(job, { ...ctx, key: '', input: { ...input, seconds: 15 } })).toMatchObject({ ok: false, costMicros: 0, detail: 'unsupported-input' });
  expect(calls).toBe(0);
});

test('deadline during upload stops before submission and transport errors never echo credentials', async () => {
  let clock = 0;
  const adapter = higgsfieldAdapter({ now: () => clock, fetch: async () => {
    clock = ctx.deadlineMs;
    throw new Error(key);
  } });
  expect(await adapter.run(job, ctx)).toMatchObject({ ok: false, costMicros: 0, detail: 'poll-timeout' });
  const broken = higgsfieldAdapter({ now: () => 0, fetch: async () => { throw new Error(key); } });
  expect(await broken.run(job, ctx)).toMatchObject({ ok: false, output: {}, detail: 'provider-unavailable' });
});

test('HTTP 422 returns the full hold, with no key in seat response or audit', async () => {
  const r = await runVideoSeat(true);
  expect(r).toMatchObject({ held: holdMicros(job), committed: 0, secretFree: true, failure: 'run-failed' });
  expect(r.retried).toBe(true);
  expect(r.ledger).toContainEqual({ kind: 'settle', delta_micros: 0 });
  expect(r.ledger).toContainEqual({ kind: 'release', delta_micros: holdMicros(job) });
});

test('late poll, echoed video URL and echoed request id are never delivered', async () => {
  for (const mode of ['late', 'url', 'id']) {
    let clock = 0;
    const adapter = higgsfieldAdapter({ now: () => clock, fetch: async (url, init) => {
      if (init.method === 'PUT') return new Response(null);
      const path = new URL(url).pathname;
      if (path === api.uploadPath) return Response.json({ upload_url: api.apiBase + '/put', public_url: api.apiBase + '/input' });
      if (path === api.seatVideo.path) return Response.json({
        status: 'queued', request_id: mode === 'id' ? key : 'req',
        status_url: api.apiBase + api.statusPrefix + 'req' + api.statusSuffix,
      });
      if (mode === 'late') clock = ctx.deadlineMs;
      return Response.json({ status: 'completed', video: { url: api.apiBase + '/' + (mode === 'url' ? key : 'video') } });
    } });
    const r = await adapter.run(job, ctx);
    expect(JSON.stringify(r).includes(key)).toBe(false);
    expect(r).toMatchObject(mode === 'late'
      ? { ok: false, output: { requestId: 'req' }, costMicros: holdMicros(job), detail: 'poll-timeout' }
      : { ok: false, output: {}, detail: 'invalid-response' });
  }
});

test('a $0.80 seat cannot buy a second video or open another hold', async () => {
  const r = await runVideoSeat(false);
  expect(r.video).toBe(true);
  expect(r.second).toBe('seat-cap-reached');
  expect(r.secondCalls).toBe(0);
  expect(r.holds).toBe(1);
});

test('job lengths must fit the fixed price at policy load', () => {
  const parse = (patch: Record<string, unknown>) => parseGrantPolicy({ jobs: { [id]: {
    usd_per_run: 0.40, usd_per_second: 0.04, ...patch,
  } } });
  expect(() => parse({ durations: [4, 5, 10, 15] })).toThrow(/durations/);
  expect(() => parse({ durations: [4], usd_per_second: undefined })).toThrow(/durations/);
  for (const invalid of [0, 1.5]) {
    expect(() => parse({ max_runs_per_seat: invalid })).toThrow(/max_runs_per_seat/);
  }
  expect(job.durations).toEqual([4, 5, 10]);
  expect(job.maxRunsPerSeat).toBe(1);
});

test('job lengths can exclude an affordable provider duration', async () => {
  let calls = 0;
  const adapter = higgsfieldAdapter({ now: () => 0, fetch: async () => { calls++; throw new Error(); } });
  const result = await adapter.run({ ...job, durations: [4] }, ctx);
  expect(calls).toBe(0);
  expect(result.detail).toBe('unsupported-input');
});

test('seat durations reject partial, missing and empty provider lists and accept an exact match', () => {
  const parse = (video: { durations?: number[] }) => parseGrantPolicy({ jobs: { [id]: {
    provider: job.provider, usd_per_run: job.usdPerRun, usd_per_second: job.usdPerSecond, durations: [4, 6],
  } } }, () => video).jobs[id]!;
  for (const video of [{ durations: [5, 6] }, {}, { durations: [] }]) {
    expect(() => parse(video)).toThrow(`compute-grant policy: job ${id} durations includes unsupported higgsfield length 4`);
  }
  expect(parse({ durations: [4, 6] }).durations).toEqual([4, 6]);
});

test('higgsfield job durations must be a subset of provider durations at policy load', () => {
  const parseJob = (jobId: string, spec: Record<string, unknown>) => parseGrantPolicy({ jobs: { [jobId]: spec } }).jobs[jobId]!;
  expect(() => parseJob(id, { provider: 'higgsfield', usd_per_run: 0.40, usd_per_second: 0.04, durations: [6] }))
    .toThrow(new RegExp(`${id}.*\\b6\\b|\\b6\\b.*${id}`));
  expect(parseJob(id, { provider: 'higgsfield', usd_per_run: 0.40, usd_per_second: 0.04, durations: [4, 5, 10] }).durations)
    .toEqual([4, 5, 10]);
  expect(parseJob(id, { provider: 'higgsfield', usd_per_run: 0.40 }).durations).toBeUndefined();
  expect(parseJob('image-to-3d-meshy', { provider: 'meshy', usd_per_run: 0.60 }).durations).toBeUndefined();
  expect(parseJob('image-to-3d-meshy', { provider: 'meshy', usd_per_run: 0.40, usd_per_second: 0.04, durations: [6] }).durations).toEqual([6]);
  expect(parseJob('gpu-probe', { provider: 'runpod', max_seconds: 300, max_usd_per_hour: 0.6 }).durations).toBeUndefined();
  expect(parseJob('gpu-probe', { provider: 'runpod', usd_per_run: 0.40, usd_per_second: 0.04, durations: [6] }).durations).toEqual([6]);
});

test('a 6 s request injected past policy load is refused before any fetch', async () => {
  let calls = 0;
  const adapter = higgsfieldAdapter({ now: () => 0, fetch: async () => { calls++; throw new Error(key); } });
  const result = await adapter.run({ ...job, durations: [6] }, { ...ctx, input: { ...input, seconds: 6 } });
  expect(calls).toBe(0);
  expect(result).toMatchObject({ ok: false, costMicros: 0, detail: 'unsupported-input' });
});

test('an open video hold counts even with spare concurrency, other jobs remain uncapped', () => {
  expect(secondAdmission(id, false)).toBe('seat-cap-reached');
  expect(secondAdmission('image-to-3d-meshy', true)).toBe('admitted');
  expect(secondAdmission('gpu-probe', true)).toBe('admitted');
});

for (const mode of ['submit', 'once', 'cap', 'deadline']) {
  test(`Higgsfield 429 — ${mode} keeps a single submission and settles by acceptance`, async () => {
    const { calls, adapter } = throttledVideo(mode, key, ctx.deadlineMs);
    if (mode === 'cap' || mode === 'submit') {
      const accepted = mode === 'cap';
      const r = await relayVideo(adapter, key, input, accepted);
      const cost = accepted ? holdMicros(job) : 0;
      expect(r.status).toBe(accepted ? 502 : 429);
      expect(r.body.error.code).toBe(accepted ? 'run-failed' : 'rate-limited');
      expect(r.body.cost).toBe(usd(cost));
      expect(r.committed).toBe(cost);
      expect(r.audit[0]?.costMicros).toBe(cost);
      expect(JSON.stringify(r)).not.toContain(key);
      expect(calls.submits).toBe(1);
      if (accepted) {
        expect(r.retryCode).toBe('seat-cap-reached');
        expect(r.body.error.message).toBe('poll-timeout');
        expect(r.body.request_id).toBe('req');
        expect(r.audit[0]).toMatchObject({ request_id: 'req' });
      } else {
        expect(r.body).not.toHaveProperty('request_id');
        expect(r.audit[0]).not.toHaveProperty('request_id');
      }
      calls.submits = calls.polls = calls.waits.length = 0;
    }
    const result = await adapter.run(job, ctx);
    expect(JSON.stringify(result)).not.toContain(key);
    expect(calls.submits).toBe(1);
    if (mode === 'submit') {
      expect(result).toMatchObject({ ok: false, detail: 'rate-limited', costMicros: 0, output: {} });
      expect(calls.polls).toBe(0);
      expect(calls.waits).toEqual([]);
    } else {
      expect(result).toMatchObject(mode === 'once'
        ? { ok: true, output: { requestId: 'req', videoUrl: api.apiBase + '/movie' }, costMicros: holdMicros(job) }
        : { ok: false, detail: 'poll-timeout', output: { requestId: 'req' }, costMicros: holdMicros(job) });
      expect(calls.polls).toBe(mode === 'cap' ? api.maxPolls : mode === 'once' ? 2 : 1);
      expect(calls.waits).toEqual(Array(mode === 'cap' ? api.maxPolls - 1 : 1).fill(api.pollIntervalMs));
    }
  });
}

test('video caller receives the relay job id without writing a movie on failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'video-timeout-'));
  try {
    const seatsPath = seatsFile(root);
    mkdirSync(dirname(seatsPath));
    writeFileSync(seatsPath, JSON.stringify({ seats: [{ grant: 'grant_fixture', jobs: [id], relay: api.apiBase, token: 'fixture' }] }));
    const result = await runVideoOnSeat({
      seatsPath, outDir: root, image: new Blob([Buffer.from(input.image_b64, 'base64')]),
      prompt: input.prompt, seconds: input.seconds,
      fetch: async () => Response.json({ error: { code: 'run-failed', message: 'poll-timeout' }, request_id: 'req' }, { status: 502 }),
    });
    expect(result).toMatchObject({ ok: false, refusal: 'engine-unavailable', requestId: 'req' });
    expect(readdirSync(root)).not.toContain('tour.mp4');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('relay failure exposes only an opaque policy-approved id, never a signed link or key', async () => {
  for (const requestId of ['req', key, api.apiBase + '/result?token=private']) {
    const r = await relayVideo({
      id: job.provider, run: async () => ({
        ok: false, seconds: 0, costMicros: holdMicros(job), detail: 'poll-timeout',
        output: { requestId, videoUrl: api.apiBase + '/result?token=private', format: 'mp4' },
      }),
    }, key, input, false);
    expect(Object.keys(r.body).sort()).toEqual(requestId === 'req' ? ['cost', 'error', 'left', 'request_id'] : ['cost', 'error', 'left']);
    expect(JSON.stringify(r.audit)).not.toContain('private');
    expect(JSON.stringify(r.audit)).not.toContain(key);
  }
});
