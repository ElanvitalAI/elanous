import { expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HiggsfieldAuth } from './auth.js';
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
