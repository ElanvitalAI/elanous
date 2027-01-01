// CONNECT-STUDIO-WEB-PAGES — build and serve the actual PWA in a test universe.
import { cpSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { handleStaticAppRequest } from '../../../nexus/api/static-app.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const manifest = (id: string, name: string, mode: 'free' | 'hidden' | 'company') => ({
  studio: {
    id, name: { en: name }, packs: [], look: { theme: 'basic', icon: 'basic' },
    home: 'chat', menu: [], elans: [], weaves: [], access: { mode },
    web: { pictures: [`https://example.test/${id}.png`], availability: 'available' },
  },
});

const publicPagesScenario: SimWorldScenario = {
  id: 'CONNECT-STUDIO-WEB-PAGES',
  title: 'Every public studio has a web page in the build',
  async run(ctx) {
    const source = resolve(import.meta.dir, '../../../..');
    const root = ctx.universeRoot;
    const sourceApp = join(source, 'apps', 'pwa');
    const app = join(root, 'apps', 'pwa');
    mkdirSync(join(root, 'apps'), { recursive: true });
    cpSync(sourceApp, app, { recursive: true, filter: path => {
      const parts = relative(sourceApp, path).split(sep);
      return !parts.some(part => ['node_modules', '.next', 'out', '.pwa-generations'].includes(part));
    } });
    symlinkSync(join(sourceApp, 'node_modules'), join(app, 'node_modules'), 'dir');
    for (const entry of ['src', 'scripts', 'graphs', 'policies', 'catalog', 'docs', 'skills', 'node_modules']) {
      if (existsSync(join(source, entry))) symlinkSync(join(source, entry), join(root, entry), 'dir');
    }
    symlinkSync(join(source, 'apps', 'desktop'), join(root, 'apps', 'desktop'), 'dir');
    cpSync(join(source, 'plugins'), join(root, 'plugins'), { recursive: true });
    for (const [id, name, mode] of [
      ['gallery', 'Gallery Studio', 'free'],
      ['hidden', 'Hidden Studio', 'hidden'],
      ['company', 'Company Studio', 'company'],
    ] as const) {
      const directory = join(root, 'plugins', id);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'plugin.json'), JSON.stringify(manifest(id, name, mode)));
    }
    const build = Bun.spawn([process.execPath, join(app, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], {
      cwd: app, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, ELANOUS_PWA_SKIP_TYPECHECK: '1', ELANOUS_PWA_BUILD_CPUS: '1', ELANOUS_PWA_NO_BUILD_CACHE: '1', NEXT_TELEMETRY_DISABLED: '1' },
    });
    const [stdout, stderr, status] = await Promise.all([new Response(build.stdout).text(), new Response(build.stderr).text(), build.exited]);
    if (status !== 0) return simWorldFailure('PWA build failed', `${stdout}\n${stderr}`);
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: request => handleStaticAppRequest(new URL(request.url), { staticDir: join(app, 'out') }) });
    try {
      const gallery = await fetch(`${server.url}app/studios/gallery/`);
      const html = await gallery.text();
      if (gallery.status !== 200 || !html.includes('Gallery Studio') || !html.includes('https://example.test/gallery.png') || !html.includes('Install Elanous')) {
        return simWorldFailure('public studio page missing from PWA build or missing its contents', `status=${gallery.status} gallery=${html.includes('Gallery Studio')} picture=${html.includes('https://example.test/gallery.png')} button=${html.includes('Install Elanous')}`);
      }
      for (const [id, name] of [['basic', 'Basic'], ['atelier', 'Atelier'], ['developer', 'Developer']] as const) {
        const response = await fetch(`${server.url}app/studios/${id}/`);
        const page = await response.text();
        if (response.status !== 200 || !page.includes(name) || !page.includes('Install Elanous')) {
          return simWorldFailure('bundled public studio page missing from PWA build', `${id}: status=${response.status}`);
        }
      }
      for (const id of ['hidden', 'company']) {
        const response = await fetch(`${server.url}app/studios/${id}/`);
        if (response.status !== 404) return simWorldFailure('non-public studio has a PWA page', `${id}: status=${response.status}`);
      }
      ctx.recorder.event('public-pages', { gallery: gallery.status, basic: 200, atelier: 200, developer: 200, hidden: 404, company: 404 });
      return { ok: true };
    } finally {
      server.stop(true);
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  publicPagesScenario,
  { ...publicPagesScenario, id: 'GOAL-LAND-REPAIR-66898-PROOF' },
];
