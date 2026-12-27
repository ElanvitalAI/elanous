import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generateStaticParams } from '../../../../apps/pwa/src/app/studios/[id]/page.js';
import { renderPublicStudio, renderStudioDeclaration } from '../../../../apps/pwa/src/lib/studio-public-render.js';
import { publicStudios } from '../../../../apps/pwa/src/lib/studio-public-catalog.js';
import { PluginHost } from '../../../plugins/core/host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MARKET-WEB-PAGE',
  title: 'Public studio pages use shelf declarations and retain unavailable pages',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'public-studios');
    const cwd = join(root, 'apps', 'pwa');
    const plugins = join(root, 'plugins');
    mkdirSync(cwd, { recursive: true });
    const declare = (id: string, name: string, availability: string, mode = 'free') => {
      const dir = join(plugins, id); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id, studio: {
        id, name: { en: name }, packs: [], look: { theme: 'basic', icon: 'basic' }, home: 'chat',
        menu: [], elans: [], weaves: [], access: { mode },
        web: { pictures: [`https://example.org/${id}.png`], availability },
      } }));
    };
    declare('gallery', 'Gallery Studio', 'available');
    declare('retired', 'Retired Studio', 'unavailable');
    declare('private', 'Private Studio', 'available', 'hidden');
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('studio.web.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const old = process.cwd();
    try {
      process.chdir(cwd);
      const paths = generateStaticParams().map(row => row.id).sort();
      const basic = await renderPublicStudio('basic');
      const host = new PluginHost({ log: () => {}, hudSet: () => {}, requestRender: () => {}, focusPane: () => {} }, null, { userDir: plugins, packsDir: join(root, 'packs') });
      await host.discover();
      const shelf = host.listStudios().find(studio => studio.id === 'gallery');
      const retired = publicStudios(root).find(studio => studio.id === 'retired')!;
      const retiredHtml = renderStudioDeclaration(retired);
      check('public paths include bundled declarations', paths, ['atelier', 'basic', 'developer']);
      check('C1 built-in basic page has its image and install button', [basic.includes('src="/app/studio-art/basic.svg"'), basic.includes('href="https://github.com/ElanvitalAI/elanous/releases"')], [true, true]);
      check('C2 shelf preserves declared name and image', [shelf?.name.en, shelf?.web?.pictures], ['Gallery Studio', ['https://example.org/gallery.png']]);
      check('E1 unavailable page states it is unavailable', retiredHtml.includes('This studio is no longer available.'), true);
      check('E1 unavailable page does not offer install', retiredHtml.includes('Install Elanous'), false);
      check('U1 route renders by studio id without device connection', paths.includes('basic') && basic.includes('<h1') && !basic.includes('Connect your device'), true);
      writeFileSync(join(plugins, 'gallery', 'plugin.json'), '{');
      let errorMessage = '';
      try { publicStudios(root); } catch (error) { errorMessage = error instanceof Error ? error.message : String(error); }
      check('unreadable declaration is reported instead of an empty catalog', errorMessage, 'cannot read studio declaration: gallery');

      const repo = resolve(import.meta.dir, '../../../..');
      process.chdir(join(repo, 'apps', 'pwa'));
      const shipped = generateStaticParams().map(row => row.id).sort();
      const pages = await Promise.all(shipped.map(async id => {
        const page = await renderPublicStudio(id);
        return [id, page.includes(`src="/app/studio-art/${id}.svg"`), existsSync(join(repo, 'apps', 'pwa', 'public', 'studio-art', `${id}.svg`)), page.includes('href="https://github.com/ElanvitalAI/elanous/releases"')];
      }));
      check('C1 every bundled public studio renders its picture and install link', pages, [
        ['atelier', true, true, true], ['basic', true, true, true], ['developer', true, true, true],
      ]);
    } finally { process.chdir(old); }
    return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
  },
}];
