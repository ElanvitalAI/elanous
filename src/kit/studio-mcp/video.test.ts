import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { videoJob } from '../compute-grant/client.js';
import { video } from './commands/video.js';
import type { StudioContext } from './registry.js';
import { createSeatVideoRunner } from './runner-video.js';
import { createStudioServer } from './server.js';

test('video validates workspace and duration before using the second file and translating the cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mcp-video-'));
  try {
    const cwd = join(root, 'workspace');
    mkdirSync(cwd);
    const image_path = 'photo.png';
    writeFileSync(join(cwd, image_path), Buffer.from('iVBORw0KGgo=', 'base64'));
    writeFileSync(join(root, image_path), 'outside');
    symlinkSync(root, join(cwd, 'escape'), 'junction');
    const seatsPaths = ['first', 'second'].map(name => join(root, name));
    for (const [i, path] of seatsPaths.entries()) writeFileSync(path, JSON.stringify({ seats: [
      { grant: 'grant_0123456789ab', jobs: [videoJob], until: i ? '2099-01-01' : '2000-01-01', relay: 'https://relay.test', token: 'fixture' },
    ] }));
    const requests: unknown[] = [];
    const ctx: StudioContext = { cwd, locale: 'ko', runner: { run: async () => ({ refused: 'no-credit' }) },
      videoRunner: createSeatVideoRunner({ seatsPaths, fetch: async (_, init) => {
        requests.push(JSON.parse(String(init?.body)));
        return Response.json({ error: { code: 'seat-cap-reached' } }, { status: 402 });
      } }) };
    expect(await video.run(ctx, { image_path, seconds: 12 })).toMatchObject({ code: 'bad-duration' });
    for (const path of ['../photo.png', 'escape/photo.png']) {
      expect(await video.run(ctx, { image_path: path })).toMatchObject({ code: 'bad-path' });
      expect(await video.run(ctx, { image_path, out_dir: path })).toMatchObject({ code: 'bad-path' });
    }
    expect(requests).toHaveLength(0);
    expect(await video.run(ctx, { image_path })).toEqual({ code: 'seat-cap-reached', message: '이 좌석의 영상 1건을 이미 썼어요.' });
    expect(requests).toMatchObject([{ job: videoJob, input: { seconds: 10 } }]);
    const serve = createStudioServer(new Map([['video', video]]), { ...ctx, locale: 'en' });
    const reply = await serve({ jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'video', arguments: { image_path } } });
    expect(reply?.result).toMatchObject({
      content: [{ type: 'text', text: 'You have already used the one video for this seat.' }],
      structuredContent: { code: 'seat-cap-reached' },
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
