import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HiggsfieldAuth, loadHiggsfieldPolicy } from './auth.js';
import { HiggsfieldClient } from './client.js';

test('checks a saved key without forwarding the provider error', async () => {
  const key = 'synthetic-rejected-key';
  const auth = new HiggsfieldAuth({
    keyStore: { get: async () => key, set: async () => {} },
    fetch: async () => new Response(key, { status: 401 }),
  });
  expect(await auth.check()).toEqual({ ok: false, reason: 'invalid-credentials' });
});

test('the public configuration reports unsupported API GLB and a missing subscription CLI without touching credentials', async () => {
  const fail = () => { throw new Error('Unexpected credential access'); };
  const options = { keyStore: { get: fail, set: fail }, fetch: fail };
  const client = new HiggsfieldClient(new HiggsfieldAuth(options), '.');
  const subscription = new HiggsfieldAuth({ ...options, mode: 'subscription', spawnCli: async () => null });
  expect(await client.imageTo3d({ image: 'https://fixture.invalid/image.png' })).toEqual({ ok: false, reason: 'unsupported' });
  expect(await subscription.connectSubscription()).toEqual({ ok: false, reason: 'cli-install-required', installCommand: 'npm install -g @higgsfield/cli' });
});

test('subscription login hands off headless interaction without touching KeyStore', async () => {
  if (process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY) return;
  const fail = () => { throw new Error('Unexpected KeyStore access'); };
  const auth = new HiggsfieldAuth({ keyStore: { get: fail, set: fail }, mode: 'subscription' });
  expect(await auth.connectSubscription()).toEqual({
    ok: false, reason: 'login-interaction-required', loginCommand: 'higgsfield auth login',
  });
});

test('subscription login then checks the CLI session without credential transfer', async () => {
  const calls: boolean[] = [];
  const fail = () => { throw new Error('Unexpected KeyStore access'); };
  const auth = new HiggsfieldAuth({ keyStore: { get: fail, set: fail }, mode: 'subscription',
    spawnCli: async ({ capture }) => {
      calls.push(capture);
      return { code: 0, stdout: capture ? JSON.stringify({ authenticated: true }) : '' };
    },
  });
  expect(await auth.connectSubscription()).toEqual({ ok: true, mode: 'subscription' });
  expect(calls).toEqual([false, true]);
});

test('research includes a dated public source for each requested topic', () => {
  const readme = readFileSync(new URL('./README.md', import.meta.url), 'utf8');
  for (const topic of [
    '공개 API', '연결 확인', 'Windows', '토큰 저장', '이미지 생성', '이미지→영상',
    '작업·링크 만료', '이미지→3D GLB', '구독·API 과금', '앱의 대리 호출',
  ]) {
    const row = readme.split('\n').find(line => line.startsWith(`| ${topic}`));
    expect(row).toMatch(/\d{4}-\d{2}-\d{2}.*\]\(https:\/\//);
  }
});

test('video result saves playable MP4 and rejects fake or truncated media without artifacts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'higgsfield-video-'));
  try {
    const fixture = readFileSync(new URL('../../ux-sim/sim-world/desktop/fixtures/higgsfield.mp4', import.meta.url));
    let media = fixture;
    const auth = new HiggsfieldAuth({ keyStore: { get: async () => 'fixture-key', set: async () => {} } });
    auth.session = async (fn: any) => fn({
      submit: async () => ({ status: 'completed', video: { url: 'https://fixture.invalid/video' } }),
      download: async () => new Response(media), containsSecret: () => false,
    });
    const client = new HiggsfieldClient(auth, dir);
    const run = () => client.imageToVideo({ image: 'https://fixture.invalid/input.png', prompt: 'test' });
    const result = await run();
    expect(result.ok).toBe(true);
    if (result.ok) expect(readFileSync(result.file)).toEqual(media);
    media = fixture.subarray(0, Math.floor(fixture.length * 0.75));
    expect(await run()).toEqual({ ok: false, reason: 'invalid-result' });
    media = Buffer.from('000000106674797069736f6d00000000', 'hex');
    expect(await run()).toEqual({ ok: false, reason: 'invalid-result' });
    const box = (type: string, payload: Buffer) => { const header = Buffer.alloc(8); header.writeUInt32BE(payload.length + 8); header.write(type, 4); return Buffer.concat([header, payload]); };
    const handler = Buffer.alloc(12); handler.write('vide', 8);
    media = Buffer.concat([fixture.subarray(0, 28), box('moov', box('trak', box('mdia', box('hdlr', handler)))), box('mdat', Buffer.from([1]))]);
    expect(await run()).toEqual({ ok: false, reason: 'invalid-result' });
    media = Buffer.from(fixture); // Real metadata, but no video samples in the media data.
    media.writeUInt32BE(0, 739);
    expect(await run()).toEqual({ ok: false, reason: 'invalid-result' });
    expect(readdirSync(dir)).toHaveLength(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a paid clip is never lost and never paid twice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'higgsfield-order-'));
  const film = readFileSync(new URL('../../ux-sim/sim-world/desktop/fixtures/higgsfield.mp4', import.meta.url));
  const policy = { ...loadHiggsfieldPolicy(), pollIntervalMs: 1 };
  const asked: string[] = [];
  let paid = 0, answers = true, status = 'in_progress', knows = true;
  // The shapes the real program answers with: a list with the number, one job, a list of jobs.
  const job = () => ({ id: 'job-1', status, created_at: new Date().toISOString(), params: { prompt: 'wood grows' },
    ...(status === 'completed' ? { result_url: 'https://fixture.invalid/film' } : { result_url: null }) });
  const press = () => new HiggsfieldClient(new HiggsfieldAuth({ mode: 'subscription', policy,
    keyStore: { get: async () => undefined, set: async () => {} }, fetch: async () => new Response(film),
    spawnCli: async ({ args }) => {
      asked.push(args[1]!);
      if (args[1] === 'create') { paid++; if (!answers) throw new Error('line broke'); return { code: 0, stdout: '["job-1"]' }; }
      if (args[1] === 'list') return { code: 0, stdout: JSON.stringify(knows ? [job()] : []) };
      if (args[1] === 'wait' && status === 'in_progress') return { code: 1, stdout: '' };
      return { code: 0, stdout: JSON.stringify(job()) };
    },
  }), dir).imageToVideo({ image: new Blob(['picture']), prompt: 'wood grows', seconds: 4 });
  try {
    expect(await press()).toEqual({ ok: false, reason: 'still-making' });
    expect([paid, asked]).toEqual([1, ['create', 'wait', 'get']]);
    // Every press is a program of its own here: the number is read from the folder, as after a restart.
    expect(await press()).toEqual({ ok: false, reason: 'still-making' });
    status = 'completed';
    expect((await press()).ok).toBe(true);
    expect([paid, readdirSync(dir).length]).toEqual([1, 1]);

    // The order was sent, but the line broke before its number came: the supplier's own list knows it.
    answers = false;
    expect(await press()).toEqual({ ok: false, reason: 'still-making' });
    answers = true;
    expect((await press()).ok).toBe(true);
    expect(paid).toBe(2);

    // Two wishes for the same clip at the same time are two orders.
    expect((await Promise.all([press(), press()])).map(one => one.ok)).toEqual([true, true]);
    expect(paid).toBe(4);

    // The supplier says it failed: nothing is kept, the next press is a new order.
    status = 'failed';
    expect(await press()).toEqual({ ok: false, reason: 'job-failed' });
    status = 'completed'; knows = false;
    expect((await press()).ok).toBe(true);
    expect(paid).toBe(6);
    expect(readdirSync(dir).filter(name => name.startsWith('.order'))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an order nobody can look up is asked about, and an order nobody could fetch keeps its number', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'higgsfield-doubt-'));
  const film = readFileSync(new URL('../../ux-sim/sim-world/desktop/fixtures/higgsfield.mp4', import.meta.url));
  const policy = { ...loadHiggsfieldPolicy(), pollIntervalMs: 1 };
  const statusUrl = new URL(`${policy.statusPrefix}r-1${policy.statusSuffix}`, policy.apiBase).href;
  let paid = 0, order: () => Response = () => { throw new Error('line broke'); }, file: () => Response = () => new Response(film);
  const own = () => new HiggsfieldClient(new HiggsfieldAuth({ mode: 'api-key', policy, keyStore: { get: async () => 'k-1', set: async () => {} },
    fetch: async input => {
      const url = String(input);
      if (url.endsWith(policy.video.path)) { paid++; return order(); }
      return url === statusUrl ? Response.json({ status: 'completed', video: { url: 'https://fixture.invalid/film' } }) : file();
    } }), dir).imageToVideo({ image: 'https://fixture.invalid/a.png', prompt: 'wood grows', seconds: 4 });
  const left = () => readdirSync(dir).filter(name => name.startsWith('.order')).length;
  const list = () => readFileSync(join(dir, 'unfetched-orders.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { order: string | null; why: string });
  try {
    expect(await own()).toEqual({ ok: false, reason: 'maybe-paid' });
    expect([paid, left()]).toEqual([1, 1]);
    // Now the person knows; the next press is a new order, and the doubtful one stays on the list.
    order = () => Response.json({ status: 'queued', request_id: 'r-1', status_url: statusUrl });
    expect((await own()).ok).toBe(true);
    expect([paid, left(), list()]).toMatchObject([2, 0, [{ order: null, why: 'ordered-again' }]]);
    // A clear no is not a doubt; a supplier in trouble is.
    order = () => new Response('no', { status: 402 });
    expect(await own()).toEqual({ ok: false, reason: 'provider-rejected' });
    expect(left()).toBe(0);
    order = () => new Response('later', { status: 503 });
    expect(await own()).toEqual({ ok: false, reason: 'maybe-paid' });
    order = () => Response.json({ status: 'queued', request_id: 'r-1', status_url: statusUrl });
    file = () => new Response('gone', { status: 404 });
    const said: unknown[] = [];
    for (let i = 0; i < policy.orders.tries; i++) said.push((await own() as { reason: string }).reason);
    expect(said).toEqual([...Array(policy.orders.tries - 1).fill('still-making'), 'not-fetched']);
    expect([paid, left(), list().at(-1)]).toMatchObject([5, 0, { order: 'r-1', why: 'not-fetched' }]);

    // The subscription's own list cannot be read: the same question, not a second order.
    let orders = 0;
    const plan = () => new HiggsfieldClient(new HiggsfieldAuth({ mode: 'subscription', policy, keyStore: { get: async () => undefined, set: async () => {} },
      spawnCli: async ({ args }) => { if (args[1] === 'create') { orders++; throw new Error('line broke'); } return { code: 1, stdout: '' }; } }), dir)
      .imageToVideo({ image: new Blob(['picture']), prompt: 'wood grows', seconds: 4 });
    expect(await plan()).toEqual({ ok: false, reason: 'still-making' });
    expect(await plan()).toEqual({ ok: false, reason: 'maybe-paid' });
    expect(orders).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
