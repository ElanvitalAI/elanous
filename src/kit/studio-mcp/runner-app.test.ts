import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withAppGen3d, withAppImage, withAppVideo } from './runner-app.js';

test('a computer without the app keeps using the class seat for 3D, pictures and films', async () => {
  const home = await mkdtemp(join(tmpdir(), 'studio-no-app-'));
  try {
    const bridge = { home, platform: 'linux' as const };
    const signal = new AbortController().signal;
    const model = { glb_path: '/seat/model.glb', engine: 'runpod' as const, source: 'seat' as const };
    const picture = { png_path: '/seat/picture.png', seconds: 1 };
    const film = { mp4_path: '/seat/film.mp4', seconds: 2 };
    expect(await withAppGen3d({ run: async () => model }, 'en', bridge).run({ image_path: '/in.jpg', quality: 'preview', out_dir: home }, signal)).toEqual(model);
    expect(await withAppImage({ run: async () => picture }, 'en', bridge).run({ prompt: 'A neutral display', outDir: home }, signal)).toEqual(picture);
    expect(await withAppVideo({ run: async () => film, recover: async () => ({ refused: 'not-found' }) }, 'en', bridge)
      .run({ imagePath: '/in.jpg', outDir: home, prompt: 'Turn', seconds: 5 }, signal)).toEqual(film);
  } finally { await rm(home, { recursive: true, force: true }); }
});
