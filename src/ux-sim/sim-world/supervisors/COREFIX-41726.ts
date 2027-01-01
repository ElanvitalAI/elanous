import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { createAppPromoteRoute } from '../../../nexus/apps/app-promote.js';
import { fingerprintAppSourceDirectory, withAppSourceLock } from '../../../nexus/apps/app-source-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-41726',
  title: 'Approved Nexus promotion records a matching live version; mismatched receipts do not apply',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'corefix-41726');
    const source = join(root, 'apps', 'demo-app');
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'app.yaml'), 'slug: demo-app\n');
    const lifecycle = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
    const simulations = createAppSimulationStore(join(root, 'simulations.sqlite'));
    const versions = createAppVersionStore({ databasePath: join(root, 'versions.sqlite'), lifecycle, simulations, thumbnails: { head: () => ({ exists: false }) } });
    try {
      const fingerprint = fingerprintAppSourceDirectory(source);
      simulations.record({ runId: 'run-1', events: [{ kind: 'app.sim.step', appId: 'demo-app', runId: 'run-1', ts: Date.now(), data: { step: 'check', message: 'passed', receiptId: 'receipt-1' } }], receipts: [{ id: 'receipt-1', appId: 'demo-app', runId: 'run-1', outcome: 'passed', summary: 'passed', appFingerprint: fingerprint }] });
      const route = createAppPromoteRoute({ simulations, lifecycle, hasApp: appId => appId === 'demo-app', authorizeOwner: req => req.headers.get('authorization') === 'Bearer member-owner', currentFingerprint: () => fingerprintAppSourceDirectory(source), withSourceLock: (appId, run) => withAppSourceLock(appId, source, run), config: () => ({ appPromoteReceiptTtlMs: 60_000 }) });
      const invoke = async (receiptId: string) => {
        const req = new Request('http://localhost/v1/apps/demo-app/promote', { method: 'POST', headers: { authorization: 'Bearer member-owner', 'content-type': 'application/json' }, body: JSON.stringify({ appId: 'demo-app', fingerprint, receiptId }) });
        return routeRequest(req, { appRoutes: [route] } as never, {} as never, null, createDevProxyRuntimeRef());
      };
      const bad = await invoke('wrong-receipt');
      const wrongRows = lifecycle.events('demo-app').filter(e => e.action === 'promoted').length;
      const response = await invoke('receipt-1');
      const promoted = lifecycle.events('demo-app').filter(e => e.action === 'promoted');
      const event = promoted[0];
      const matches = versions.list('demo-app', 'live').filter(v => v.versionId === event?.appVersion && v.eventId === event?.id);
      const good = response?.status === 200 && promoted.length === 1 && !!event?.appVersion && event.runId === 'run-1' && event.receiptId === 'receipt-1' && event.appFingerprint === fingerprint && matches.length === 1;
      const failures: string[] = [];
      if (!good) failures.push(`C1: expected HTTP 200 and exactly one matching live version and lifecycle for run-1; observed HTTP ${response?.status ?? 'missing'}, version ${event?.appVersion ?? 'missing'}, lifecycle ${promoted.length}, checkpoints ${matches.length}.`);
      if (bad?.status !== 409 || wrongRows !== 0 || !good) failures.push(`E1: expected wrong receipt HTTP 409 with 0 promotions and valid receipt HTTP 200 with 1 matching version; observed HTTP ${bad?.status ?? 'missing'}, promotions ${wrongRows}, valid HTTP ${response?.status ?? 'missing'}, matching versions ${matches.length}.`);
      if (!good) failures.push(`U1: expected the real Nexus router to apply one live version matching its lifecycle; observed HTTP ${response?.status ?? 'missing'}, lifecycle version ${event?.appVersion ?? 'missing'}, matching versions ${matches.length}.`);
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { versions.close(); simulations.close(); lifecycle.close(); }
  },
}];
