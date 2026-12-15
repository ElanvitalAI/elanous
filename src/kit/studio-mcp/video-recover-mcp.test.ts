import { afterEach, expect, test } from 'bun:test';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { recoveryFixture } from '../../ux-sim/sim-world/simkit/atelier-video-recover.js';
import { video } from './commands/video.js';
import type { StudioContext } from './registry.js';
import { createSeatVideoRunner } from './runner-video.js';

const image_path = 'photo.png';
const request_id = 'req';
const fixtures: ReturnType<typeof recoveryFixture>[] = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.close(); });

function setup(fetch?: (url: string, init?: RequestInit) => Promise<Response>) {
  const f = recoveryFixture();
  fixtures.push(f);
  const cwd = realpathSync(f.root);
  writeFileSync(join(cwd, image_path), Buffer.from(f.input.image_b64, 'base64'));
  const seatsPaths = [f.other, f.owner].map((seat, i) => {
    const path = join(cwd, String(i));
    writeFileSync(path, JSON.stringify({ seats: [seat] }));
    return path;
  });
  const ctx: StudioContext = { cwd, runner: { run: async () => ({ refused: 'no-credit' }) },
    videoRunner: createSeatVideoRunner({ seatsPaths, fetch: fetch ?? f.fetch }) };
  return { f, ctx };
}

test('video returns the billed request_id on timeout', async () => {
  const { ctx } = setup();
  expect(await video.run(ctx, { image_path })).toMatchObject({ code: 'engine-unavailable', request_id });
});

test('video recovers on the original seat into out_dir without a new run', async () => {
  const { f, ctx } = setup();
  await f.run();
  const ledger = f.ledger();
  f.calls.status = 'completed';
  const result = await video.run(ctx, { request_id, out_dir: 'movies' });
  expect(result.mp4_path).toBeString();
  const path = String(result.mp4_path);
  expect(dirname(path)).toBe(join(ctx.cwd, 'movies'));
  expect(readFileSync(path, 'utf8')).toBe('fixture movie');
  expect(f.ledger()).toEqual(ledger);
  expect(f.calls.submits).toBe(1);
});

test('pending recovery preserves the id for retry', async () => {
  const { f, ctx } = setup();
  await f.run();
  expect(await video.run(ctx, { request_id })).toMatchObject({ code: 'recover-pending', request_id });
});

test('invalid or conflicting inputs never reach the relay', async () => {
  let calls = 0;
  const { ctx } = setup(async () => { calls++; throw new Error(); });
  for (const args of [{ image_path, request_id }, { request_id: '../req' }, { request_id: 'a b' },
    { request_id: '' }, { request_id, out_dir: '../outside' }]) {
    expect(await video.run(ctx, args)).toMatchObject({ code: 'bad-path' });
  }
  expect(calls).toBe(0);
});

test('video only exposes safe ids and policy refusal codes', async () => {
  let code = 'run-failed';
  const { ctx } = setup(async () => Response.json({
    error: { code, message: 'private detail' }, request_id: 'https://example.test/private',
  }, { status: 502 }));
  expect(await video.run(ctx, { image_path })).not.toHaveProperty('request_id');
  for (code of ['recover-expired', 'recover-exhausted', 'recover-unsupported', 'run-failed', 'toString']) {
    const result = await video.run(ctx, { request_id });
    expect(result.code).toBe(code === 'toString' ? 'engine-unavailable' : code);
    expect(JSON.stringify(result)).not.toContain('private');
  }
});
