import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createVersionPreviewManager, saveVersionPreviewSnapshot, closeVersionPreviewManager, versionPreviewAvailability, versionPreviewFileDigests } from './app-version-preview.js';
import { diffVersionFiles } from '../../app-card/version-note.js';
import type { NexusAppHost } from './app-host.js';
import { fingerprintAppSourceDirectory } from './app-source-snapshot.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createObjectStore } from '../../storage/object-store.js';
import {
  createAppVersionAutoSaver,
  createAppVersionStore,
  formatVersionThumbnailKey,
  openAppVersionStore,
  reconcileInstalledVersion,
  type AppVersionTrigger,
} from './app-versions.js';
import { createAppLifecycleStore } from './app-db.js';
import { createAppLifecycleEvent, type AppLifecycleAction } from './app-lifecycle-ledger.js';
import { createAppSimulationStore } from './app-simulation-db.js';
import { routeRequest, type NexusHttpServerOpts } from '../api/http-server.js';
import { createDevProxyRuntimeRef } from '../api/admin-dev-proxy.js';

function world() {
  const root = mkdtempSync(join(tmpdir(), 'app-version-history-'));
  const lifecycle = createAppLifecycleStore(join(root, 'app-lifecycle.sqlite'));
  const simulations = createAppSimulationStore(join(root, 'app-simulation.sqlite'));
  const thumbnails = createObjectStore({ provider: 'local', localDir: join(root, 'objects'), bucket: '', publicBucket: '', prefix: '' });
  const store = createAppVersionStore({ databasePath: join(root, 'app-versions.sqlite'), lifecycle, simulations, thumbnails });
  function seed(index: number, trigger: AppVersionTrigger, extra: { appId?: string; fingerprint?: string; environment?: 'simulation' | 'live'; outcome?: 'succeeded' | 'failed'; simulationOutcome?: 'passed' | 'failed'; action?: AppLifecycleAction; versionId?: string } = {}) {
    const appId = extra.appId ?? 'notes';
    const fingerprint = extra.fingerprint ?? index.toString(16).padStart(64, '0');
    const event = createAppLifecycleEvent({ appId, action: extra.action ?? (trigger === 'restore' ? 'rolled-back' : trigger === 'deploy' ? 'promoted' : 'simulated'),
      environment: extra.environment ?? 'simulation', actor: 'system', outcome: extra.outcome ?? 'succeeded',
      appVersion: extra.versionId ?? `version-${index}`, appFingerprint: fingerprint, receiptId: `receipt-${index}`, runId: `run-${index}` },
    { id: () => `event-${index}`, now: () => new Date(`2026-11-12T03:${String(index).padStart(2, '0')}:00.000Z`) });
    lifecycle.appendEvent(event);
    simulations.record({ runId: event.runId, events: [{ kind: 'app.sim.step', appId, runId: event.runId, ts: index,
      data: { step: 'preview', message: 'done', receiptId: event.receiptId } }],
    receipts: [{ id: event.receiptId, appId, runId: event.runId, appFingerprint: fingerprint, outcome: extra.simulationOutcome ?? 'passed', summary: 'Preview complete' }] });
    const thumbnailObjectKey = `apps/${appId}/versions/${event.appVersion}/${fingerprint}/${event.receiptId}.png`;
    thumbnails.put(thumbnailObjectKey, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nZsAAAAASUVORK5CYII=', 'base64'), { contentType: 'image/png' });
    return { eventId: event.id, trigger, summary: `Updated screen ${index}`,
      thumbnailObjectKey: `apps/${appId}/versions/${event.appVersion}/${fingerprint}/${event.receiptId}.png` };
  }
  return { root, lifecycle, simulations, thumbnails, store, seed, close() { store.close(); simulations.close(); lifecycle.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('msb1 history simulation persists all four checkpoint triggers with exact ledger identity', () => {
  const w = world();
  try {
    for (const [index, trigger] of (['agent-turn', 'deploy', 'edit', 'restore'] as const).entries()) {
      const input = w.seed(index + 1, trigger);
      const saved = w.store.checkpoint('notes', input);
      expect(saved.versionId).toBe(`version-${index + 1}`);
      expect(saved.occurredAt).toBe(w.lifecycle.events('notes')[index]!.occurredAt);
      expect(saved.eventId).toBe(input.eventId);
      expect(saved.thumbnailObjectKey).toBe(input.thumbnailObjectKey);
      expect(w.store.checkpoint('notes', input)).toEqual(saved);
    }
    const first = w.store.get('notes', 'version-1', 'simulation')!;
    expect(w.store.checkpoint('notes', { eventId: first.eventId, trigger: first.trigger, summary: first.summary, thumbnailObjectKey: first.thumbnailObjectKey })).toEqual(first);
    const reopened = openAppVersionStore(w.root, w.thumbnails);
    try {
      expect(reopened.list('notes').map(row => row.trigger)).toEqual(['restore', 'edit', 'deploy', 'agent-turn']);
      expect(reopened.get('notes', 'version-2', 'simulation')?.receiptId).toBe('receipt-2');
      expect(reopened.get('other', 'version-2', 'simulation')).toBeNull();
      expect(reopened.list('notes', 'live')).toEqual([]);
    } finally { reopened.close(); }
  } finally { w.close(); }
});

test('history refuses mismatched app, receipt, thumbnail, failed event and immutable rewrites', () => {
  const w = world();
  try {
    const input = w.seed(1, 'edit');
    expect(() => w.store.checkpoint('other', input)).toThrow('lifecycle event unavailable');
    expect(() => w.store.checkpoint('notes', { ...input, thumbnailObjectKey: 'https://other.invalid/image.png' })).toThrow('thumbnail does not match');
    w.store.checkpoint('notes', input);
    expect(() => w.store.checkpoint('notes', { ...input, summary: 'Rewritten' })).toThrow('immutable');
    const mismatch = createAppVersionStore({ databasePath: join(w.root, 'mismatch.sqlite'), lifecycle: w.lifecycle, thumbnails: w.thumbnails,
      simulations: { snapshot: appId => ({ ...w.simulations.snapshot(appId), receipts: w.simulations.snapshot(appId).receipts.map(row => ({ ...row, appFingerprint: 'f'.repeat(64) })) }) } });
    try { expect(() => mismatch.checkpoint('notes', input)).toThrow('receipt does not match'); }
    finally { mismatch.close(); }
    expect(() => w.store.checkpoint('notes', w.seed(2, 'edit', { outcome: 'failed' }))).toThrow('lacks version evidence');
    const missingImage = w.seed(3, 'edit');
    w.thumbnails.delete(missingImage.thumbnailObjectKey);
    expect(() => w.store.checkpoint('notes', missingImage)).toThrow('thumbnail unavailable');
    expect(w.store.list('notes')).toHaveLength(1);
  } finally { w.close(); }
});

test('unchanged edits coalesce while restores remain new records and environments stay separate', () => {
  const w = world();
  try {
    const original = w.store.checkpoint('notes', w.seed(1, 'edit'));
    const fingerprint = original.fingerprint;
    expect(w.store.checkpoint('notes', w.seed(2, 'agent-turn', { fingerprint }))).toEqual(original);
    expect(w.store.checkpoint('notes', w.seed(3, 'restore', { fingerprint })).versionId).toBe('version-3');
    w.store.checkpoint('notes', w.seed(4, 'deploy', { fingerprint, environment: 'live' }));
    expect(w.store.list('notes', 'simulation')).toHaveLength(2);
    expect(w.store.list('notes', 'live')).toHaveLength(1);
  } finally { w.close(); }
});

test('owner history HTTP route uses the production store and rejects untrusted metadata before persistence', async () => {
  const w = world();
  let opened = 0;
  const opts = {
    metaApi: { bearerToken: 'owner', noAuth: false },
    appHost: { handle: () => undefined, getManifest: (slug: string) => slug === 'notes' ? { slug } : undefined },
    appVersionStore: () => { opened++; return openAppVersionStore(w.root, w.thumbnails); },
    appVersionPreviewRoot: w.root,
  } as unknown as NexusHttpServerOpts;
  const request = (path: string, method = 'GET', body?: unknown, authorized = true) => routeRequest(new Request(`http://nexus.invalid/v1/apps/${path}`, {
    method, headers: { 'sec-fetch-site': 'cross-site', ...(authorized ? { authorization: 'Bearer owner' } : {}), 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), opts, {} as never, null, createDevProxyRuntimeRef());
  try {
    const input = w.seed(1, 'agent-turn');
    expect((await request('notes/versions/checkpoints', 'POST', input, false))?.status).toBe(401);
    expect((await request('other/versions'))?.status).toBe(404);
    expect((await request('notes/versions?environment=wrong'))?.status).toBe(400);
    expect((await request('notes/versions', 'POST', input))?.status).toBe(405);
    expect((await request('notes/versions/checkpoints', 'POST', { ...input, versionId: 'forged' }))?.status).toBe(400);
    expect((await request('notes/versions/checkpoints', 'POST', { ...input, summary: 'x'.repeat(5000) }))?.status).toBe(413);
    expect(opened).toBe(0);
    const saved = await request('notes/versions/checkpoints', 'POST', input);
    expect(saved?.status).toBe(201);
    expect(saved?.headers.get('cache-control')).toBe('no-store');
    const result = await saved!.json() as { checkpoint: { versionId: string } };
    expect(result.checkpoint.versionId).toBe('version-1');
    const listed = await request('notes/versions');
    expect(listed?.status).toBe(200);
    const enrichedHistory = await listed!.json() as { versions: Array<Record<string, unknown>> };
    {
      // Verify the original history fields independently of the newer availability metadata.
      const listed = Response.json({ versions: enrichedHistory.versions.map(({ previewAvailability: _availability, ...version }) => version) });
    expect(await listed!.json()).toEqual({ versions: w.store.list('notes') });
    }
    expect((await request('notes/version-preview?version=version-1&environment=simulation', 'GET', undefined, false))?.status).toBe(401);
    expect((await request('other/version-preview?version=version-1&environment=simulation'))?.status).toBe(404);
    expect((await request('notes/version-preview?version=version-1&environment=bad'))?.status).toBe(400);
    expect((await request('notes/version-preview?version=absent&environment=simulation'))?.status).toBe(404);
    const preview = await request('notes/version-preview?version=version-1&environment=simulation');
    expect(preview?.status).toBe(200);
    expect(preview?.headers.get('cache-control')).toBe('no-store');
    expect((await preview!.json() as { image: string }).image).toMatch(/^iVBOR/);
    w.thumbnails.delete(input.thumbnailObjectKey);
    expect((await request('notes/version-preview?version=version-1&environment=simulation'))?.status).toBe(404);
    {
      const listed = Response.json(enrichedHistory);
    expect(await listed!.json()).toEqual({ versions: w.store.list('notes').map(version => ({ ...version, previewAvailability: 'unavailable' })) });
    }
    expect((await request('notes/versions/checkpoints', 'POST', { ...input, thumbnailObjectKey: 'wrong' }))?.status).toBe(409);
  } finally { w.close(); }
});


test('version history opens its recorded hosted snapshot on an isolated origin', async () => {
  const w = world();
  const appRoot = join(w.root, 'apps', 'notes');
  mkdirSync(join(appRoot, 'out'), { recursive: true });
  writeFileSync(join(appRoot, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nfrontend: { kind: static-export, out: out }\nroles: { owner: { via: nexus-session } }\n');
  writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>old notes</body></html>');
  const fingerprint = fingerprintAppSourceDirectory(appRoot);
  try {
    await saveVersionPreviewSnapshot('notes', fingerprint, appRoot, w.root);
    w.store.checkpoint('notes', w.seed(1, 'edit', { fingerprint }));
    w.store.checkpoint('notes', w.seed(2, 'deploy', { fingerprint: 'a'.repeat(64), environment: 'live', versionId: 'legacy-before-retention' }));
    writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>live notes</body></html>');
    const opts = { metaApi: { bearerToken: 'owner', noAuth: false }, appHost: { handle: () => undefined, getManifest: (slug: string) => slug === 'notes' ? { slug } : undefined },
      appVersionStore: () => openAppVersionStore(w.root, w.thumbnails), appVersionPreviewRoot: w.root } as unknown as NexusHttpServerOpts;
    const request = (path: string, authorized = true, method = 'POST') => routeRequest(new Request(`http://nexus.invalid/v1/apps/${path}`, { method, headers: authorized ? { authorization: 'Bearer owner' } : {} }), opts, {} as never, null, createDevProxyRuntimeRef());
    const listed = await request('notes/versions', true, 'GET');
    const history = await listed!.json() as { versions: Array<{ versionId: string; previewAvailability: string }> };
    expect(history.versions.find(version => version.versionId === 'version-1')?.previewAvailability).toBe('available');
    expect(history.versions.find(version => version.versionId === 'legacy-before-retention')?.previewAvailability).toBe('unavailable');
    const legacy = await request('notes/versions/legacy-before-retention/preview?environment=live');
    expect(legacy?.status).toBe(404);
    expect(await legacy!.json()).toEqual({ error: 'preview-unavailable' });
    const missingObject = createObjectStore({ provider: 'local', localDir: join(w.root, 'app-preview-objects'), bucket: '', publicBucket: '', prefix: '' });
    const objectKey = missingObject.list('apps/notes/source/')[0]!;
    missingObject.delete(objectKey);
    const afterDelete = await request('notes/versions', true, 'GET');
    expect(((await afterDelete!.json()) as { versions: Array<{ versionId: string; previewAvailability: string }> }).versions.find(row => row.versionId === 'version-1')?.previewAvailability).toBe('unavailable');
    writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>old notes</body></html>');
    await saveVersionPreviewSnapshot('notes', fingerprint, appRoot, w.root);
    writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>live notes</body></html>');
    expect((await request('notes/versions/version-1/preview?environment=simulation', false))?.status).toBe(401);
    expect((await request('notes/versions/version-2/preview?environment=simulation'))?.status).toBe(404);
    const opened = await request('notes/versions/version-1/preview?environment=simulation');
    expect(opened?.status).toBe(201);
    const { previewUrl } = await opened!.json() as { previewUrl: string };
    expect((await fetch(new URL('/', previewUrl))).status).toBe(404);
    const accept = await fetch(previewUrl, { redirect: 'manual' });
    expect(accept.status).toBe(200);
    expect(await accept.text()).toContain('history.replaceState');
    const cookie = accept.headers.get('set-cookie')!.split(';')[0]!;
    const response = await fetch(new URL('/', previewUrl), { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('old notes');
    expect((await fetch(new URL('/v1/chat', previewUrl), { headers: { cookie } })).status).toBe(404);
    expect((await fetch(new URL('/__rpc/delete', previewUrl), { method: 'POST', headers: { cookie } })).status).toBe(404);
    expect((await request('notes/versions/version-1/preview?environment=live'))?.status).toBe(404);
    rmSync(join(w.root, 'app-preview-snapshots', 'notes', fingerprint));
    const unavailable = await request('notes/versions/version-1/preview?environment=simulation');
    expect(unavailable?.status).toBe(404);
    expect(await unavailable!.json()).toEqual({ error: 'preview-unavailable' });
    expect((await fetch(new URL('/', previewUrl), { headers: { cookie } })).status).toBe(200);
  } finally { closeVersionPreviewManager(w.root); w.close(); }
});

test('snapshot availability does not turn corrupt metadata or read errors into unavailable', () => {
  const root = mkdtempSync(join(tmpdir(), 'preview-availability-'));
  const fingerprint = 'b'.repeat(64);
  try {
    expect(versionPreviewAvailability('notes', fingerprint, root)).toBe('unavailable');
    mkdirSync(join(root, 'app-preview-snapshots', 'notes'), { recursive: true });
    writeFileSync(join(root, 'app-preview-snapshots', 'notes', fingerprint), 'broken');
    expect(versionPreviewAvailability('notes', fingerprint, root)).toBe('unknown');
    rmSync(join(root, 'app-preview-snapshots', 'notes', fingerprint));
    mkdirSync(join(root, 'app-preview-snapshots', 'notes', fingerprint));
    expect(versionPreviewAvailability('notes', fingerprint, root)).toBe('unknown');
    expect(versionPreviewAvailability('../other', fingerprint, root)).toBe('unknown');
    rmSync(join(root, 'app-preview-snapshots', 'notes', fingerprint), { recursive: true });
    writeFileSync(join(root, 'app-preview-snapshots', 'notes', fingerprint), 'c'.repeat(64));
    mkdirSync(join(root, 'app-preview-objects', 'private', 'apps', 'notes', 'source', `${fingerprint}--${'c'.repeat(64)}`), { recursive: true });
    expect(versionPreviewAvailability('notes', fingerprint, root)).toBe('unknown');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('preview opens a private legacy static app without widening its live host', async () => {
  const w = world();
  const appRoot = join(w.root, 'legacy');
  mkdirSync(join(appRoot, 'out'), { recursive: true });
  writeFileSync(join(appRoot, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: legacy\ntitle: Legacy\nfrontend: { kind: static-export, out: out }\n');
  writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>legacy screen</body></html>');
  const fingerprint = fingerprintAppSourceDirectory(appRoot);
  let host: NexusAppHost | undefined;
  const manager = createVersionPreviewManager(w.root, { listen: async mounted => { host = mounted; return { url: 'http://127.0.0.1:1234/', stop() {} }; } });
  try {
    await saveVersionPreviewSnapshot('legacy', fingerprint, appRoot, w.root);
    const opened = await manager.open('legacy', fingerprint);
    const accept = await host!.handle(new Request(`http://legacy.app.localhost${new URL(opened.previewUrl).pathname}`, { headers: { host: 'legacy.app.localhost' } }));
    expect(accept?.status).toBe(200);
    const cookie = accept!.headers.get('set-cookie')!.split(';')[0]!;
    const screen = await host!.handle(new Request('http://legacy.app.localhost/', { headers: { host: 'legacy.app.localhost', cookie } }));
    expect(screen?.status).toBe(200);
    expect(await screen!.text()).toContain('legacy screen');
  } finally { manager.close(); w.close(); }
});

test('superseding a preview while its listener starts closes the orphan', async () => {
  const w = world();
  const appRoot = join(w.root, 'notes');
  mkdirSync(join(appRoot, 'out'), { recursive: true });
  writeFileSync(join(appRoot, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nfrontend: { kind: static-export, out: out }\nroles: { owner: { via: nexus-session } }\n');
  writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>snapshot</body></html>');
  const fingerprint = fingerprintAppSourceDirectory(appRoot);
  let release!: () => void;
  const stalled = new Promise<void>(resolve => { release = resolve; });
  let calls = 0, stopped = 0;
  const manager = createVersionPreviewManager(w.root, { listen: async () => {
    if (++calls === 1) await stalled;
    return { url: 'http://127.0.0.1:1234/', stop() { stopped++; } };
  } });
  try {
    await saveVersionPreviewSnapshot('notes', fingerprint, appRoot, w.root);
    const first = manager.open('notes', fingerprint).then(() => 'opened', () => 'closed');
    const second = await manager.open('notes', fingerprint);
    release();
    expect(await first).toBe('closed');
    expect(second.previewUrl).toStartWith('http://127.0.0.1:1234/');
    expect(stopped).toBe(1);
  } finally { release(); manager.close(); w.close(); }
  expect(stopped).toBe(2);
});

test('preview expires exactly on time and stays app scoped', async () => {
  const w = world();
  const appRoot = join(w.root, 'notes');
  mkdirSync(join(appRoot, 'out'), { recursive: true });
  writeFileSync(join(appRoot, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: notes\ntitle: Notes\nfrontend: { kind: static-export, out: out }\nroles: { owner: { via: nexus-session } }\n');
  writeFileSync(join(appRoot, 'out', 'index.html'), '<html><body>snapshot</body></html>');
  const fingerprint = fingerprintAppSourceDirectory(appRoot);
  let now = Date.parse('2026-12-30T00:00:00.000Z');
  let previewHost: NexusAppHost | undefined;
  const manager = createVersionPreviewManager(w.root, { now: () => now, listen: async host => { previewHost = host; return { url: 'http://127.0.0.1:1234/', stop() {} }; } });
  try {
    await saveVersionPreviewSnapshot('notes', fingerprint, appRoot, w.root);
    const opened = await manager.open('notes', fingerprint);
    expect(opened.expiresAt).toBe('2026-12-30T00:30:00.000Z');
    const path = new URL(opened.previewUrl).pathname;
    const call = (url: string, cookie = '') => previewHost!.handle(new Request(`http://${url}`, { headers: { host: url.split('/')[0]!, ...(cookie ? { cookie } : {}) } }));
    const accepted = await call(`notes.app.localhost${path}`);
    expect(accepted?.status).toBe(200);
    const cookie = accepted!.headers.get('set-cookie')!.split(';')[0]!;
    expect((await call('notes.app.localhost/', cookie))?.status).toBe(200);
    expect((await call('other.app.localhost/', cookie))?.status).toBe(404);
    expect((await call('notes.app.localhost/v1/chat', cookie))?.status).toBe(404);
    expect((await call('notes.app.localhost/v1/files', cookie))?.status).toBe(404);
    now = Date.parse('2026-12-30T00:30:00.000Z');
    expect((await call('notes.app.localhost/', cookie))?.status).toBe(410);
  } finally { manager.close(); w.close(); }
});

test('mf3 counterexample: a successful lifecycle event cannot checkpoint a failed simulation receipt', () => {
  const w = world();
  try {
    const input = w.seed(1, 'edit', { simulationOutcome: 'failed' });
    expect(() => w.store.checkpoint('notes', input)).toThrow('simulation receipt does not match version');
    expect(w.store.list('notes')).toEqual([]);
  } finally { w.close(); }
});

test('mf3 counterexample: coalesced event replay keeps its original return value after newer saves and reopen', () => {
  const w = world();
  try {
    const original = w.store.checkpoint('notes', w.seed(1, 'edit'));
    const unchanged = w.seed(2, 'agent-turn', { fingerprint: original.fingerprint });
    expect(w.store.checkpoint('notes', unchanged)).toEqual(original);
    w.store.checkpoint('notes', w.seed(3, 'edit'));
    const reopened = openAppVersionStore(w.root, w.thumbnails);
    try {
      expect(reopened.checkpoint('notes', unchanged)).toEqual(original);
      expect(() => reopened.checkpoint('notes', { ...unchanged, summary: 'Changed replay input' })).toThrow('immutable');
      expect(() => reopened.checkpoint('notes', { ...unchanged, trigger: 'deploy' })).toThrow('immutable');
      expect(() => reopened.checkpoint('other', unchanged)).toThrow('immutable');
      expect(reopened.list('notes')).toHaveLength(2);
    } finally { reopened.close(); }
  } finally { w.close(); }
});

test('mf3 counterexample: caller triggers cannot relabel lifecycle actions or bypass unchanged-edit coalescing', () => {
  const w = world();
  try {
    const original = w.store.checkpoint('notes', w.seed(1, 'edit'));
    const cases: readonly [AppVersionTrigger, AppLifecycleAction][] = [
      ['deploy', 'simulated'], ['restore', 'simulated'], ['edit', 'promoted'], ['agent-turn', 'restored'],
      ['deploy', 'created'], ['restore', 'paused'], ['edit', 'receipt-issued'],
    ];
    for (const [offset, [trigger, action]] of cases.entries()) {
      const input = w.seed(offset + 2, trigger, { action, fingerprint: original.fingerprint });
      expect(() => w.store.checkpoint('notes', input)).toThrow('lifecycle action does not match checkpoint trigger');
    }
    expect(w.store.list('notes')).toEqual([original]);
  } finally { w.close(); }
});

test('restore producer supports restored and rolled-back actions with an exact new OID as ledger version', () => {
  const w = world();
  try {
    const oid = 'a'.repeat(40);
    const restored = w.store.checkpoint('notes', w.seed(1, 'restore', { action: 'restored', versionId: oid }));
    expect(restored.versionId).toBe(oid);
    expect(restored.thumbnailObjectKey).toContain(`/versions/${oid}/`);
    expect(w.store.checkpoint('notes', w.seed(2, 'restore')).trigger).toBe('restore');
    expect(w.store.checkpoint('notes', w.seed(3, 'deploy', { action: 'upgrade' })).trigger).toBe('deploy');
  } finally { w.close(); }
});


test('mf1 same-version new edit and agent-turn events coalesce without weakening version immutability', () => {
  const w = world();
  try {
    const original = w.store.checkpoint('notes', w.seed(1, 'edit'));
    for (const [offset, trigger] of (['edit', 'agent-turn'] as const).entries()) {
      const unchanged = w.seed(offset + 2, trigger, { versionId: original.versionId, fingerprint: original.fingerprint });
      expect(w.store.checkpoint('notes', unchanged)).toEqual(original);
      expect(w.store.checkpoint('notes', unchanged)).toEqual(original);
    }
    expect(() => w.store.checkpoint('notes', w.seed(4, 'edit', { versionId: original.versionId }))).toThrow('immutable');
    expect(() => w.store.checkpoint('notes', w.seed(5, 'restore', { versionId: original.versionId, fingerprint: original.fingerprint }))).toThrow('immutable');
    expect(w.store.list('notes')).toEqual([original]);
  } finally { w.close(); }
});

test('mf1 mapping-write rollback permits retry of a same-version event and preserves replay after later saves', () => {
  const w = world();
  const db = new Database(join(w.root, 'app-versions.sqlite'));
  try {
    const original = w.store.checkpoint('notes', w.seed(1, 'edit'));
    const unchanged = w.seed(2, 'agent-turn', { versionId: original.versionId, fingerprint: original.fingerprint });
    db.exec(`CREATE TRIGGER reject_request BEFORE INSERT ON app_version_checkpoint_requests
      WHEN NEW.event_id = 'event-2' BEGIN SELECT RAISE(ABORT, 'checkpoint-map-failed'); END`);
    expect(() => w.store.checkpoint('notes', unchanged)).toThrow('checkpoint-map-failed');
    expect(db.query("SELECT event_id FROM app_version_checkpoint_requests WHERE event_id = 'event-2'").get()).toBeNull();
    expect(w.store.list('notes')).toEqual([original]);
    db.exec('DROP TRIGGER reject_request');
    expect(w.store.checkpoint('notes', unchanged)).toEqual(original);
    w.store.checkpoint('notes', w.seed(3, 'edit'));
    const reopened = openAppVersionStore(w.root, w.thumbnails);
    try {
      expect(reopened.checkpoint('notes', unchanged)).toEqual(original);
      expect(() => reopened.checkpoint('notes', { ...unchanged, summary: 'Changed retry' })).toThrow('immutable');
      expect(reopened.list('notes')).toHaveLength(2);
    } finally { reopened.close(); }
  } finally { db.close(); w.close(); }
});

test('APP-VERSION-HISTORY-LIVE: auto-saver wires agent-turn, deploy, edit and restore triggers with installed versionId reconciliation', () => {
  const w = world();
  try {
    const autoSaver = createAppVersionAutoSaver({ store: w.store, lifecycle: w.lifecycle });
    const turnInput = w.seed(1, 'agent-turn', { environment: 'simulation' });
    const savedTurn = autoSaver.onAgentTurn({
      appId: 'notes', eventId: turnInput.eventId, summary: '에이전트 첫 화면 생성', installedVersionId: 'version-1',
    });

    const editInput = w.seed(2, 'edit', { environment: 'simulation' });
    const savedEdit = autoSaver.onEdit({
      appId: 'notes', eventId: editInput.eventId, summary: '직접 헤더 문구 수정', installedVersionId: 'version-2',
    });

    const deployInput = w.seed(3, 'deploy', { environment: 'live' });
    const savedDeploy = autoSaver.onDeploy({
      appId: 'notes', eventId: deployInput.eventId, summary: '운영 배포 완료', installedVersionId: 'version-3',
    });

    const restoreInput = w.seed(4, 'restore', { environment: 'live', action: 'restored' });
    const savedRestore = autoSaver.onRestore({
      appId: 'notes', eventId: restoreInput.eventId, summary: '안정 버전으로 되돌림', installedVersionId: 'version-4',
    });

    expect(savedTurn.trigger).toBe('agent-turn');
    expect(savedEdit.trigger).toBe('edit');
    expect(savedDeploy.trigger).toBe('deploy');
    expect(savedRestore.trigger).toBe('restore');
    expect(savedDeploy.thumbnailObjectKey).toBe(
      formatVersionThumbnailKey('notes', savedDeploy.versionId, savedDeploy.fingerprint, savedDeploy.receiptId),
    );

    const mismatchInput = w.seed(5, 'deploy', { environment: 'live', versionId: 'version-5' });
    expect(() => autoSaver.onDeploy({
      appId: 'notes', eventId: mismatchInput.eventId, summary: '불일치 설치본', installedVersionId: 'version-999',
    })).toThrow('installed version does not match checkpoint event');

    const listed = w.store.list('notes');
    expect(listed).toHaveLength(4);
    expect(reconcileInstalledVersion(listed, 'version-4')?.eventId).toBe(savedRestore.eventId);
    expect(reconcileInstalledVersion(listed, 'version-missing')).toBeNull();
  } finally { w.close(); }
});

test('version notes persist counts and remain immutable', () => {
  const w = world();
  try {
    const input = { ...w.seed(1, 'edit'), noteInput: { sentence: '목록 정리\nignored', files: [{ path: 'page.ts', kind: 'changed' as const }] } };
    const saved = w.store.checkpoint('notes', input);
    expect(saved.note).toEqual({ sentence: '목록 정리', files: [{ path: 'page.ts', kind: 'changed' }], counts: { added: 0, changed: 1, removed: 0 } });
    expect(w.store.list('notes')[0]?.note).toEqual(saved.note);
    expect(w.store.checkpoint('notes', input)).toEqual(saved);
    expect(() => w.store.checkpoint('notes', { ...input, noteInput: { ...input.noteInput, files: [] } })).toThrow('immutable');
  } finally { w.close(); }
});

test('retained preview snapshots supply source-only digests for notes', async () => {
  const w = world();
  try {
    const source = join(w.root, 'source'); mkdirSync(join(source, 'out'), { recursive: true });
    writeFileSync(join(source, 'app.yaml'), 'slug: notes\n');
    writeFileSync(join(source, 'out', 'index.html'), 'generated');
    const first = fingerprintAppSourceDirectory(source);
    await saveVersionPreviewSnapshot('notes', first, source, w.root);
    writeFileSync(join(source, 'page.ts'), 'example');
    const second = fingerprintAppSourceDirectory(source);
    await saveVersionPreviewSnapshot('notes', second, source, w.root);
    const before = versionPreviewFileDigests('notes', first, w.root);
    const after = versionPreviewFileDigests('notes', second, w.root);
    expect(Object.keys(before)).toEqual(['app.yaml']);
    expect(diffVersionFiles(before, after)).toEqual([{ path: 'page.ts', kind: 'added' }]);
    expect(() => versionPreviewFileDigests('notes', 'a'.repeat(64), w.root)).toThrow();
  } finally { w.close(); }
});

test('checkpoint derives notes from retained preview snapshots and keeps retry stable', async () => {
  const w = world();
  const source = join(w.root, 'source'); mkdirSync(source);
  try {
    writeFileSync(join(source, 'page.ts'), 'first');
    const first = fingerprintAppSourceDirectory(source);
    await saveVersionPreviewSnapshot('notes', first, source, w.root);
    const store = openAppVersionStore(w.root, w.thumbnails);
    try {
      const input1 = { ...w.seed(1, 'agent-turn', { fingerprint: first }), summary: '예약 화면 만들기' };
      expect(store.checkpoint('notes', input1).note).toEqual({ sentence: '예약 화면 만들기', files: [{ path: 'page.ts', kind: 'added' }], counts: { added: 1, changed: 0, removed: 0 } });
      writeFileSync(join(source, 'page.ts'), 'second');
      const second = fingerprintAppSourceDirectory(source);
      await saveVersionPreviewSnapshot('notes', second, source, w.root);
      const input2 = { ...w.seed(2, 'edit', { fingerprint: second }), summary: '목록 정리' };
      expect(store.checkpoint('notes', input2).note).toEqual({ sentence: '목록 정리', files: [{ path: 'page.ts', kind: 'changed' }], counts: { added: 0, changed: 1, removed: 0 } });
      expect(store.checkpoint('notes', input1).note?.sentence).toBe('예약 화면 만들기');
    } finally { store.close(); }
  } finally { w.close(); }
});
