// One-page portion: owner requests use through the shipped route, then reads the live page.
import { join } from 'node:path';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { handleInstantApps } from '../../../instant-apps/routes.js';
import { instantAppsPolicy, type AbilityDeps } from '../../../instant-apps/abilities.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { createAppRestoreService } from '../../../nexus/apps/app-restore.js';
import { createObjectStore } from '../../../storage/object-store.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-ROLLBACK-ANY-VERSION', title: 'One-page app versions switch without a build',
  async run(ctx) {
    const store = createInstantAppStore(join(ctx.universeRoot, 'apps'), { pageBytes: 4096, versions: 10 });
    const deps: AbilityDeps = { policy: instantAppsPolicy(), answer: async () => '', speak: async () => null };
    const call = (method: string, path: string, body?: unknown) => handleInstantApps(new Request(`http://local/v1/instant-apps${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), store, deps);
    for (const text of ['one', 'two', 'three', 'wrong price']) {
      const response = await call('POST', '', { slug: 'shop', title: 'Shop', html: `<html>${text}</html>` });
      if (response.status !== 200) return simWorldFailure(`expected save 200, observed ${response.status}`);
    }
    const started = Date.now();
    const rollback = await call('POST', '/shop/use', { version: 2 });
    const live = await (await call('GET', '/shop')).json() as { app: { current: number; previous?: number; versions: { n: number }[] }; page: string };
    if (rollback.status !== 200 || live.page !== '<html>two</html>' || live.app.current !== 2 || Date.now() - started >= 5000)
      return simWorldFailure(`expected version 2 live within 5s, observed ${JSON.stringify(live)}`);
    if (live.app.previous !== 4 || live.app.versions.map(v => v.n).join(',') !== '1,2,3,4')
      return simWorldFailure(`expected previous 4 and versions 1,2,3,4, observed ${JSON.stringify(live.app)}`);
    const same = await (await call('POST', '/shop/use', { version: 2 })).json() as { app: { previous?: number } };
    if (same.app.previous !== 4) return simWorldFailure(`expected no-op to preserve previous 4, observed ${JSON.stringify(same)}`);
    await call('POST', '/shop/use', { version: 4 });
    const newest = await (await call('GET', '/shop')).json() as { app: { current: number }; page: string };
    if (newest.app.current !== 4 || newest.page !== '<html>wrong price</html>')
      return simWorldFailure(`expected version 4 live again, observed ${JSON.stringify(newest)}`);
    ctx.recorder.event('one-page-rollback', { current: newest.app.current });

    // A restore without a served-artifact materializer must not announce a live version.
    const lifecycle = createAppLifecycleStore(join(ctx.universeRoot, 'lifecycle.sqlite'));
    const simulations = createAppSimulationStore(join(ctx.universeRoot, 'simulations.sqlite'));
    const thumbnails = createObjectStore({ provider: 'local', localDir: join(ctx.universeRoot, 'objects'), bucket: '', publicBucket: '', prefix: '' });
    const versions = createAppVersionStore({ databasePath: join(ctx.universeRoot, 'versions.sqlite'), lifecycle, simulations, thumbnails });
    const restore = createAppRestoreService({ lifecycle, simulations, versions, thumbnails });
    try {
      const fingerprint = 'a'.repeat(64);
      const event = createAppLifecycleEvent({ appId: 'shop', action: 'promoted', environment: 'live', actor: 'system', outcome: 'succeeded', appVersion: 'v1', appFingerprint: fingerprint, receiptId: 'receipt-1', runId: 'run-1' }, { id: () => 'event-1', now: () => new Date('2026-01-01T00:00:00Z') });
      lifecycle.appendEvent(event);
      simulations.record({ runId: 'run-1', events: [{ kind: 'app.sim.step', appId: 'shop', runId: 'run-1', ts: 1, data: { step: 'preview', message: 'ok', receiptId: 'receipt-1' } }], receipts: [{ id: 'receipt-1', appId: 'shop', runId: 'run-1', appFingerprint: fingerprint, outcome: 'passed', summary: 'version one' }] });
      const key = `apps/shop/versions/v1/${fingerprint}/receipt-1.png`;
      thumbnails.put(key, Buffer.from('preview'), { contentType: 'image/png' });
      versions.checkpoint('shop', { eventId: 'event-1', trigger: 'deploy', summary: 'version one', thumbnailObjectKey: key });
      let refusal = 'no error';
      try { await restore.restore({ requestId: 'restore-1', appId: 'shop', targetVersionId: 'v1', environment: 'live' }); }
      catch (error) { refusal = (error as { code?: string }).code ?? 'unknown'; }
      if (refusal !== 'materialize-failed') return simWorldFailure(`expected missing live materializer refusal, observed ${refusal}`);
      if (versions.list('shop', 'live').length !== 1) return simWorldFailure('expected original live history unchanged after refusal');
    } finally { restore.close(); versions.close(); simulations.close(); lifecycle.close(); }
    return { ok: true };
  },
}];
