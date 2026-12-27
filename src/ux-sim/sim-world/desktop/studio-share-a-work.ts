// STUDIO-SHARE-A-WORK — A person shares a finished work by a link that shows the work and says it was made with Elanous
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AppManifest } from '../../../nexus/apps/app-contract.js';
import { createAppPublishRenderEntry } from '../../../nexus/apps/app-publish.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STUDIO-SHARE-A-WORK',
    title: 'A person shares a finished work by a link that shows the work and says it was made with Elanous',
    async run(ctx) {
      const failures: string[] = [];
      const check = (name: string, actual: unknown, expected: unknown): void => {
        ctx.recorder.event('desktop.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
        }
      };

      const manifests = new Map<string, AppManifest>([
        ['atelier-work', { apiVersion: 'elanous.app/v0', slug: 'atelier-work', title: 'Atelier Work' }],
      ]);
      const appRoot = join(ctx.universeRoot, 'apps', 'atelier-work');
      const entry = createAppPublishRenderEntry({
        getManifest: slug => manifests.get(slug),
        authorizeOwner: (request, slug) =>
          slug === 'atelier-work' && request.headers.get('authorization') === 'Bearer owner-token',
        rootForApp: () => appRoot,
        originForApp: slug => `https://${slug}--maker.elanous.app`,
        now: () => Date.parse('2026-12-25T05:00:00.000Z'),
      });

      const workPayload = {
        title: 'Pavilion Concept',
        markdown: '# Pavilion Concept\n\nSolar canopy over timber deck.',
        lang: 'en',
      };

      // C2: Preview exact public HTML before anything is published
      const previewRes = await entry.handleApiRequest(new Request('http://nexus.invalid/v1/apps/atelier-work/publish/preview', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer owner-token' },
        body: JSON.stringify(workPayload),
      }));
      check('preview.status', previewRes?.status, 200);
      const previewJson = previewRes?.status === 200
        ? await previewRes.json() as { html: string; title: string | null }
        : { html: '', title: null };
      check('preview.has-work', previewJson.html.includes('Solar canopy over timber deck.'), true);
      check('preview.has-attribution', previewJson.html.includes('Made with Elanous'), true);
      const docsDir = join(appRoot, 'docs');
      const publishedBeforeConfirm = existsSync(docsDir) ? readdirSync(docsDir).length : 0;
      check('preview.nothing-public-yet', publishedBeforeConfirm, 0);

      // C1: Publish and open the shared link
      const publishRes = await entry.handleApiRequest(new Request('http://nexus.invalid/v1/apps/atelier-work/publish', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer owner-token' },
        body: JSON.stringify(workPayload),
      }));
      check('publish.status', publishRes?.status, 201);
      const published = publishRes?.status === 201
        ? await publishRes.json() as { id: string; shareUrl: string }
        : { id: '', shareUrl: '' };
      check('publish.share-url-prefix', published.shareUrl.startsWith('https://atelier-work--maker.elanous.app/share/'), true);

      const shareRes = entry.handleShareRequest(new Request(`http://atelier-work.app.localhost/share/${published.id}`, {
        headers: { host: 'atelier-work.app.localhost' },
      }));
      check('share.status', shareRes?.status, 200);
      const publicHtml = shareRes?.status === 200 ? await shareRes.text() : '';
      check('share.matches-preview-exactly', publicHtml === previewJson.html, true);
      check('share.has-work', publicHtml.includes('Solar canopy over timber deck.'), true);
      check('share.has-attribution', publicHtml.includes('Made with Elanous'), true);

      // E1: Close the link at any time -> public access is disabled
      const closeRes = await entry.handleApiRequest(new Request(`http://nexus.invalid/v1/apps/atelier-work/publish/${published.id}`, {
        method: 'DELETE',
        headers: { authorization: 'Bearer owner-token' },
      }));
      check('close.status', closeRes?.status, 200);
      const afterCloseRes = entry.handleShareRequest(new Request(`http://atelier-work.app.localhost/share/${published.id}`, {
        headers: { host: 'atelier-work.app.localhost' },
      }));
      check('share.after-close-status', afterCloseRes?.status, 404);

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: failures.length === 0 ? 3 : 0, hints: 0, calls: 5 });

      if (failures.length > 0) {
        return simWorldFailure(failures[0]!, failures.join('; '));
      }
      return { ok: true };
    },
  },
];
