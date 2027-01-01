import { deepStrictEqual, match, strictEqual } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleMyApps } from '../../../app-card/routes.js';
import type { AppCardSources } from '../../../app-card/list.js';
import type { AppCard } from '../../../app-card/card.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const kinds = ['page', 'service', 'worker', 'job'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-KIND-DECLARED',
  title: 'Declared app kinds are loaded and shown with their actions',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'declared-apps');
    for (const kind of [...kinds, 'unknown']) {
      const app = join(root, kind);
      mkdirSync(join(app, 'out'), { recursive: true });
      writeFileSync(join(app, 'app.yaml'), `apiVersion: elanous.app/v0\nslug: ${kind}\ntitle: ${kind}\nkind: ${kind === 'unknown' ? 'bogus' : kind}\nfrontend: { kind: static-export, out: out }\n`);
      writeFileSync(join(app, 'out', 'index.html'), '<html><body>Small app</body></html>');
    }
    const { appHost, issues } = loadNexusAppHost(root);
    try {
      deepStrictEqual([...appHost.slugs].sort(), [...kinds].sort());
      strictEqual(issues.length, 1);
      strictEqual(issues[0]?.appDir, 'unknown');
      match(issues[0]!.reason, /\/kind.*page, service, worker, job/);
      const source = {
        root: join(ctx.universeRoot, 'state'), host: appHost,
        lifecycles: () => [], versions: () => ({ list: () => [], close: () => {} }),
      } as unknown as AppCardSources;
      const response = await handleMyApps(new Request('http://localhost/v1/my-apps'), source);
      strictEqual(response.status, 200);
      const { apps } = await response.json() as { apps: AppCard[] };
      strictEqual(apps.length, 4);
      const React = requirePwa('react');
      const { renderToStaticMarkup } = requirePwa('react-dom/server');
      const { MyAppCard } = await import('../../../../apps/pwa/src/components/my-apps/MyAppCard.js');
      for (const kind of kinds) {
        const card = apps.find(app => app.id === `hosted:${kind}`);
        strictEqual(card?.kind, kind);
        strictEqual(card.availableActions.includes('run-now'), kind === 'job');
        strictEqual(card.availableActions.includes('start'), kind === 'service' || kind === 'worker');
        const html: string = renderToStaticMarkup(React.createElement(MyAppCard, { app: card, act: async () => {} }));
        match(html, new RegExp(`>${kind[0]!.toUpperCase()}${kind.slice(1)} ·`));
        if (kind === 'page') strictEqual(/Restart|다시 시작/.test(html), false);
        if (kind === 'job') match(html, /Run now/);
      }
      ctx.recorder.event('declared-apps-listed', { kinds, rejected: issues[0]?.appDir });
      return { ok: true };
    } finally { appHost.close(); }
  },
}];
