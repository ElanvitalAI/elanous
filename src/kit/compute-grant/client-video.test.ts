import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runVideoOnSeat, videoJob } from './client.js';

test('seat video never overwrites a movie and authenticates only a relay download', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'seat-movie-'));
  try {
    const imagePath = join(outDir, 'render.png');
    const seatsPath = join(outDir, 'seats.json');
    const relay = 'https://relay.test';
    const save = (until: string) => writeFileSync(seatsPath, JSON.stringify({ seats: [
      { grant: 'grant_fixture', jobs: [videoJob], until, relay, token: 'fixture' },
    ] }));
    writeFileSync(imagePath, Buffer.from('iVBORw0KGgo=', 'base64'));
    let videoUrl: string | undefined;
    const auth: boolean[] = [];
    const run = () => runVideoOnSeat({ outDir, seatsPath, imagePath, prompt: 'pan', seconds: 5,
      fetch: async (_, init) => {
        if (init?.method === 'POST') return Response.json({ output: { videoUrl }, left: '$1' });
        auth.push(new Headers(init?.headers).has('authorization'));
        return new Response('movie-' + auth.length);
      } });
    expect(await run()).toMatchObject({ refusal: 'no-credit' });
    save('2001-01-01');
    expect(await run()).toMatchObject({ refusal: 'seat-ended' });
    save('2099-01-01');
    writeFileSync(imagePath, '');
    expect(await run()).toMatchObject({ refusal: 'bad-image' });
    writeFileSync(imagePath, Buffer.from('iVBORw0KGgo=', 'base64'));
    expect(await run()).toMatchObject({ refusal: 'engine-unavailable' });
    videoUrl = relay + '/movie';
    expect(await run()).toMatchObject({ ok: true, mp4Path: join(outDir, 'render.mp4'), seconds: 5, left: '$1' });
    videoUrl = 'https://media.test/movie';
    expect(await run()).toMatchObject({ ok: true, mp4Path: join(outDir, 'render-1.mp4') });
    expect(auth).toEqual([true, false]);
    expect(readFileSync(join(outDir, 'render.mp4'), 'utf8')).toBe('movie-1');
    expect(readFileSync(join(outDir, 'render-1.mp4'), 'utf8')).toBe('movie-2');
  } finally { rmSync(outDir, { recursive: true, force: true }); }
});
