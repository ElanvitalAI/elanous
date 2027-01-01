import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HiggsfieldAuth, loadHiggsfieldPolicy } from '../../../kit/higgsfield/auth.js';
import { HiggsfieldClient } from '../../../kit/higgsfield/client.js';
import type { SimWorldScenario } from '../types.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRODUCT-PROMISE-3D2EBEAD-19465-1-REST-W2',
  title: 'Image generation works without a reference',
  async run(ctx) {
    const output = join(ctx.universeRoot, 'images');
    await mkdir(output, { recursive: true });
    const requests: unknown[] = [];
    const policy = { ...loadHiggsfieldPolicy(), apiBase: 'https://api.test.invalid' };
    const auth = new HiggsfieldAuth({
      policy,
      keyStore: { get: async () => 'fixture-key', set: async () => {} },
      fetch: async (url, init) => {
        if (url.origin === 'https://media.test.invalid') return new Response(png);
        if (url.pathname === policy.image.path && init.method === 'POST') {
          requests.push(JSON.parse(String(init.body)));
          return Response.json({ status: 'completed', images: [{ url: 'https://media.test.invalid/image.png' }] });
        }
        return new Response(null, { status: 404 });
      },
    });
    const client = new HiggsfieldClient(auth, output);
    const generated = await client.generateImage({ prompt: 'A blue wall', size: '1k' });
    const edited = await client.editImage({ image: 'https://media.test.invalid/reference.png', instruction: 'Make it green' });
    const actual = {
      generated: generated.ok && generated.format === 'png' && (await readFile(generated.file)).equals(png),
      edited: edited.ok && edited.format === 'png' && (await readFile(edited.file)).equals(png),
      requests,
    };
    const expected = {
      generated: true,
      edited: true,
      requests: [
        { prompt: 'A blue wall', resolution: '1k', quality: 'low' },
        { prompt: 'Make it green', resolution: '1k', quality: 'low', image_urls: ['https://media.test.invalid/reference.png'] },
      ],
    };
    ctx.recorder.event('image-generation.check', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}` };
  },
}];
