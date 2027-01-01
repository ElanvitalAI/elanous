// Exercise retained preview capabilities through the real preview host with a controlled clock.
import { deepStrictEqual, rejects, strictEqual } from 'node:assert';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprintAppSourceDirectory } from '../../../nexus/apps/app-source-snapshot.js';
import { createVersionPreviewManager, saveVersionPreviewSnapshot } from '../../../nexus/apps/app-version-preview.js';
import type { NexusAppHost } from '../../../nexus/apps/app-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PREVIEW-ADDRESS-BOUNDARY',
  title: 'The scene proves preview addresses cannot outlive or escape their resource',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'preview-boundary');
    const app = join(root, 'notes');
    mkdirSync(join(app, 'out'), { recursive: true });
    writeFileSync(join(app, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nfrontend: { kind: static-export, out: out }\nroles: { public: { via: public-read } }\n');
    writeFileSync(join(app, 'out', 'index.html'), '<html><body>old snapshot</body></html>');
    const fingerprint = fingerprintAppSourceDirectory(app);
    await saveVersionPreviewSnapshot('notes', fingerprint, app, root);
    writeFileSync(join(app, 'out', 'index.html'), '<html><body>new live content</body></html>');
    let now = Date.parse('2026-12-30T00:00:00.000Z');
    let host: NexusAppHost | undefined;
    const manager = createVersionPreviewManager(root, { now: () => now, listen: async h => {
      host = h;
      return { url: 'http://127.0.0.1:1234/', stop() {} };
    } });
    try {
      const opened = await manager.open('notes', fingerprint);
      strictEqual(opened.expiresAt, '2026-12-30T00:30:00.000Z');
      const call = (hostname: string, path: string, cookie = '') => host!.handle(new Request(`http://${hostname}${path}`, {
        headers: { host: hostname, ...(cookie ? { cookie } : {}) },
      }));
      const accepted = await call('notes.app.localhost', new URL(opened.previewUrl).pathname);
      strictEqual(accepted?.status, 200);
      const cookie = accepted!.headers.get('set-cookie')!.split(';')[0]!;
      const original = await call('notes.app.localhost', '/', cookie);
      strictEqual(original?.status, 200);
      strictEqual((await original!.text()).includes('old snapshot'), true);
      strictEqual((await call('other.app.localhost', '/', cookie))?.status, 404);
      strictEqual((await call('notes.app.localhost', '/v1/files/private', cookie))?.status, 404);
      now = Date.parse('2026-12-30T00:29:59.999Z');
      strictEqual((await call('notes.app.localhost', '/', cookie))?.status, 200);
      now = Date.parse('2026-12-30T00:30:00.000Z');
      const expiredOther = await call('other.app.localhost', '/v1/files/private', cookie);
      strictEqual(expiredOther?.status, 410);
      deepStrictEqual(await expiredOther!.json(), { error: 'preview-link-expired' });
      rmSync(join(root, 'app-preview-snapshots', 'notes', fingerprint));
      await rejects(manager.open('notes', fingerprint));
      ctx.recorder.event('preview-boundary', { other: 'denied', expiredOther: 'preview-link-expired', retired: 'unavailable' });
    } finally { manager.close(); }
    return { ok: true };
  },
}];
