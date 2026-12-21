import { deepStrictEqual, equal } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createPanelPsdHandler } from '../../../../apps/desktop/src/booth-studio/panel-psd-main.js';
import { psdOffer, type PanelPsdSnapshot } from '../../../../apps/desktop/src/booth-studio/panel-psd.js';
import { photoCraftPolicy } from '../../../kit/atelier-image-edit/contract.js';
import { createEngineCache } from '../../../kit/atelier-image-edit/engine-cache.js';
import { createPhotoCraft } from '../../../kit/atelier-image-edit/photocraft.js';
import type { SimWorldScenario } from '../types.js';

const notices = ['LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE', 'ATTRIBUTION.md', 'OFL-nanum-gothic.txt'];
const panel = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAAAAACBhLHlAAAADUlEQVR4nGPg4mKAIQAB7ABR88HOzwAAAABJRU5ErkJggg==';
const banner = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAAAAABawyK/AAAADklEQVR4nGMQAQIGEAEAAyoAoQSUFEUAAAAASUVORK5CYII=';
const logo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGOQAwAAIAAfa4ND6wAAAABJRU5ErkJggg==';
const raster = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGPQAAAAKgApazFUcwAAAABJRU5ErkJggg==';
const png = (data: string) => Uint8Array.from(Buffer.from(data, 'base64')).buffer;
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-PSD-EXPORT',
  title: 'Export layered booth panels and banners through pinned PhotoCraft',
  async run(ctx) {
    const root = ctx.universeRoot;
    const asset = photoCraftPolicy.assets['darwin-arm64']!;
    equal(photoCraftPolicy.version, '0.24.6');
    equal(asset.zip_sha256, '5550efeeae6c8998746de67816a5ad5d350a0ac9db20456f6da773810fbf530a');
    equal(asset.executable_sha256, '0d0ce615427bb916c95dd26474235b07641f8017f7436a0c9fcf53ece4420564');
    const archive = await new Bun.Archive({
      'photocraft-cli': 'fixture CLI',
      ...Object.fromEntries(notices.map(name => ['licenses/' + name, 'fixture ' + name])),
    }).bytes();
    const cache = createEngineCache(root, {
      ...asset, zip_sha256: sha(archive), executable_sha256: sha('fixture CLI'),
    }, Object.assign(async () => new Response(archive), { preconnect() {} }));

    // The fake CLI serializes only what the adapter actually supplied, in stacking order.
    let fonts = true;
    let calls = 0;
    const engine = createPhotoCraft({ executable: cache.executable, platform: 'darwin',
      async run(_binary, args, cwd) {
        calls++;
        if (args[0] === 'info') return readFile(join(cwd, args[2]!), 'utf8');
        if (args.includes('type.fonts')) {
          return JSON.stringify({ command: 'type.fonts', result: { families: fonts ? ['Nanum Gothic'] : [] } });
        }
        const pixel = async (path: string) => ({ kind: 'Pixel', name: '', data: await readFile(join(cwd, path), 'base64') });
        const layers: { kind: string; name: string; data?: string; text?: object }[] = [await pixel(args[2]!)];
        const receipts = [];
        let width, height;
        for (let i = 3; i < args.length - 2; i += 4) {
          const command = args[i + 1];
          const p = JSON.parse(args[i + 3]!);
          switch (command) {
            case 'image.imageSize': ({ width, height } = p); break;
            case 'layer.renameLayer': layers[0]!.name = p.name; break;
            case 'file.placeEmbedded': layers.unshift(await pixel(p.path)); break;
            case 'type.create': layers.unshift({ kind: 'Type', name: p.name, text: { text: p.text, font: p.font } }); break;
            default: throw new Error('Unexpected PhotoCraft command');
          }
          receipts.push(JSON.stringify({ command, result: null }));
        }
        await writeFile(join(cwd, args.at(-1)!), JSON.stringify({ width, height, layers }));
        return receipts.join('\n');
      },
    });
    const handler = createPanelPsdHandler({ cache, engine, savePath: name => join(root, name), reveal() {} });
    const exportSheet = (name: string, width: number, height: number, art: string) => {
      const snapshot: PanelPsdSnapshot = { width, height, layers: [
        { kind: 'text', name: '제목', text: '전시 안내', font: 'Nanum Gothic', pt: 12, color: '#ffffff',
          baseline: [1, 1], raster: { png: png(raster), center: [1, 1] } },
        { kind: 'image', name: '로고', png: png(logo) },
        { kind: 'image', name: '배경 그림', png: png(art) },
      ] };
      return handler.handle({ action: 'export', name, snapshot });
    };
    async function refused(code: 'engine-missing' | 'engine-integrity') {
      const before = calls;
      const result = await exportSheet('refused.psd', 2, 4, panel);
      deepStrictEqual(result, { ok: false, code });
      if (!result.ok) deepStrictEqual(psdOffer(result.code), { download: true, png: true });
      equal(calls, before);
      equal((await readdir(root)).includes('refused.psd'), false);
      ctx.recorder.event('psd.refused', result);
    }
    await refused('engine-missing');
    deepStrictEqual(await handler.handle({ action: 'install' }), { ok: true });
    const version = join(root, 'engines/photocraft/0.24.6');
    const bundle = join(version, await readFile(join(version, 'current'), 'utf8'));
    for (const name of notices) equal(await readFile(join(bundle, name), 'utf8'), 'fixture ' + name);
    for (const [name, width, height, art, fallback] of [
      ['panel.psd', 2, 4, panel, false], ['banner.psd', 4, 2, banner, false], ['raster.psd', 2, 4, panel, true],
    ] as const) {
      fonts = !fallback;
      deepStrictEqual(await exportSheet(name, width, height, art), { ok: true, rasterized: fallback });
      const saved = JSON.parse(await readFile(join(root, name), 'utf8'));
      deepStrictEqual(saved, { width, height, layers: [
        fallback ? { kind: 'Pixel', name: '제목', data: raster }
          : { kind: 'Type', name: '제목', text: { text: '전시 안내', font: 'Nanum Gothic' } },
        { kind: 'Pixel', name: '로고', data: logo },
        { kind: 'Pixel', name: '배경 그림', data: art },
      ] });
      ctx.recorder.event('psd.saved', { name, layers: saved.layers });
    }
    await writeFile(join(bundle, 'payload/photocraft-cli'), 'tampered');
    await refused('engine-integrity');
    return { ok: true };
  },
}];
