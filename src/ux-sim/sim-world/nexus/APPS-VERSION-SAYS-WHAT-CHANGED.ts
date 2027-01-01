import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppVersionStore } from '../../../nexus/apps/app-versions.js';
import { saveVersionPreviewSnapshot, versionPreviewFileDigests } from '../../../nexus/apps/app-version-preview.js';
import { fingerprintAppSourceDirectory } from '../../../nexus/apps/app-source-snapshot.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-VERSION-SAYS-WHAT-CHANGED', title: 'Version history explains each change',
  async run(ctx) {
    const root = join(ctx.universeRoot, `version-note-${ctx.seed}`);
    const lifecycle = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
    const simulations = createAppSimulationStore(join(root, 'simulation.sqlite'));
    const store = createAppVersionStore({ databasePath: join(root, 'versions.sqlite'), lifecycle, simulations, thumbnails: { head: () => ({ exists: true, bytes: 1 }) } as never, previewFileDigests: (id, fingerprint) => versionPreviewFileDigests(id, fingerprint, root) });
    try {
      const source = join(root, 'source');
      mkdirSync(source, { recursive: true });
      for (let n = 1; n <= 3; n++) {
        writeFileSync(join(source, 'page.txt'), `fixture revision ${n}`);
        const fingerprint = fingerprintAppSourceDirectory(source);
        await saveVersionPreviewSnapshot('notes', fingerprint, source, root);
        const event = createAppLifecycleEvent({ appId: 'notes', action: n === 3 ? 'restored' : 'simulated', environment: 'simulation', actor: 'system', outcome: 'succeeded', appVersion: `v${n}`, appFingerprint: fingerprint, receiptId: `receipt-${n}`, runId: `run-${n}` }, { id: () => `event-${n}`, now: () => new Date(`2026-01-0${n}T00:00:00Z`) });
        lifecycle.appendEvent(event);
        simulations.record({ runId: `run-${n}`, events: [{ kind: 'app.sim.step', appId: 'notes', runId: `run-${n}`, ts: n, data: { step: 'check', message: 'ok', receiptId: `receipt-${n}` } }], receipts: [{ id: `receipt-${n}`, appId: 'notes', runId: `run-${n}`, outcome: 'passed', appFingerprint: fingerprint, summary: 'ok' }] });
        store.checkpoint('notes', { eventId: event.id, trigger: n === 3 ? 'restore' : n === 2 ? 'edit' : 'agent-turn', summary: n === 1 ? '예약 화면 만들기' : n === 2 ? '목록 정리' : '3번째 판과 같은 내용', thumbnailObjectKey: `apps/notes/versions/v${n}/${fingerprint}/receipt-${n}.png` });
      }
      const response = await routeRequest(new Request('http://nexus.invalid/v1/apps/notes/versions', { headers: { authorization: 'Bearer scene-owner' } }), {
        metaApi: { bearerToken: 'scene-owner', noAuth: false }, appHost: { handle: () => undefined, getManifest: () => ({ slug: 'notes' }) }, appVersionStore: () => ({ ...store, close() {} }),
      } as never, {} as never, null, createDevProxyRuntimeRef());
      const body = await response?.json() as { versions?: Array<Record<string, unknown>> } | undefined;
      const versions = body?.versions;
      if (response?.status !== 200 || versions?.length !== 3) return simWorldFailure(`Expected three versions from the shipped history endpoint; observed ${JSON.stringify(body)}`);
      for (const version of versions) {
        if (!version.note) return simWorldFailure(`Expected a sentence and file counts for ${version.versionId}; observed ${JSON.stringify(version)}`);
      }
      const expected = ['3번째 판과 같은 내용', '목록 정리', '예약 화면 만들기'];
      for (const [i, version] of versions.entries()) {
        const note = version.note as { sentence?: string; counts?: { added: number; changed: number; removed: number }; files?: { path: string; kind: string }[] };
        const kind = i === 2 ? 'added' : 'changed';
        if (note.sentence !== expected[i] || note.counts?.[kind] !== 1 || note.files?.[0]?.path !== 'page.txt' || note.files[0]?.kind !== kind) return simWorldFailure(`Expected ${expected[i]} and one ${kind} page.txt; observed ${JSON.stringify(note)}`);
      }
      return { ok: true };
    } finally { store.close(); simulations.close(); lifecycle.close(); }
  },
}];
