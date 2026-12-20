import { deepStrictEqual, strictEqual, notStrictEqual } from 'node:assert';
import { join } from 'node:path';
import { createObjectStore } from '../../../storage/object-store.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { createAppRestoreService } from '../../../nexus/apps/app-restore.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-RESTORE-VERSION',
  title: 'Restore creates a new version without changing synthetic history',
  async run(ctx) {
    const root = join(ctx.universeRoot, `restore-${ctx.seed}`);
    const lifecycle = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
    const simulations = createAppSimulationStore(join(root, 'simulation.sqlite'));
    const thumbnails = createObjectStore({ provider: 'local', localDir: join(root, 'objects'), bucket: '', publicBucket: '', prefix: '' });
    const versions = createAppVersionStore({ databasePath: join(root, 'versions.sqlite'), lifecycle, simulations, thumbnails });
    let materializations = 0;
    const restore = createAppRestoreService({ databasePath: join(root, 'restore.sqlite'), lifecycle, simulations, versions, thumbnails,
      materialize: () => { materializations++; }, id: () => 'synthetic-token', now: () => new Date('2026-11-13T00:00:00Z') });
    try {
      for (const n of [1, 2]) {
        const fingerprint = n.toString(16).padStart(64, '0');
        const event = createAppLifecycleEvent({ appId: 'notes', action: 'simulated', environment: 'simulation', actor: 'system', outcome: 'succeeded', appVersion: `v${n}`, appFingerprint: fingerprint, receiptId: `receipt-${n}`, runId: `run-${n}` }, { id: () => `event-${n}`, now: () => new Date(`2026-11-12T0${n}:00:00Z`) });
        lifecycle.appendEvent(event);
        simulations.record({ runId: `run-${n}`, events: [{ kind: 'app.sim.step', appId: 'notes', runId: `run-${n}`, ts: n, data: { step: 'preview', message: 'ok', receiptId: `receipt-${n}` } }], receipts: [{ id: `receipt-${n}`, appId: 'notes', runId: `run-${n}`, appFingerprint: fingerprint, outcome: 'passed', summary: `v${n}` }] });
        const key = `apps/notes/versions/v${n}/${fingerprint}/receipt-${n}.png`;
        thumbnails.put(key, Buffer.from('synthetic-thumbnail'), { contentType: 'image/png' });
        versions.checkpoint('notes', { eventId: event.id, trigger: 'edit', summary: `v${n}`, thumbnailObjectKey: key });
      }
      const before = versions.list('notes', 'simulation');
      const request = { requestId: 'restore-request', appId: 'notes', targetVersionId: 'v1', environment: 'simulation' as const };
      const result = await restore.restore(request);
      const after = versions.list('notes', 'simulation');
      strictEqual(result.event.action, 'restored');
      strictEqual(result.checkpoint.trigger, 'restore');
      strictEqual(result.checkpoint.fingerprint, before.find(v => v.versionId === 'v1')?.fingerprint);
      notStrictEqual(result.checkpoint.versionId, 'v1');
      notStrictEqual(result.checkpoint.versionId, 'v2');
      deepStrictEqual(after.filter(v => v.versionId === 'v1' || v.versionId === 'v2'), before);
      strictEqual(after.length, 3);
      strictEqual(materializations, 1);
      strictEqual((await restore.restore(request)).replayed, true);
      strictEqual(materializations, 1);
      strictEqual(versions.list('notes', 'simulation').length, 3);
      strictEqual(lifecycle.events('notes').filter(e => e.action === 'restored').length, 1);
      ctx.recorder.event('app.restore.proved', { from: 'v1', to: result.checkpoint.versionId, count: after.length });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally { restore.close(); versions.close(); simulations.close(); lifecycle.close(); }
  },
}];
