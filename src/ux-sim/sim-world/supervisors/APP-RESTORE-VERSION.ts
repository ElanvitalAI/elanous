import { Database } from 'bun:sqlite';
import { deepStrictEqual, notStrictEqual, rejects, strictEqual } from 'node:assert';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCommand } from '../../../git-fs/runner.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createAppLifecycleEvent } from '../../../nexus/apps/app-lifecycle-ledger.js';
import { createAppRestoreService } from '../../../nexus/apps/app-restore.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import {
  createAppSourceSnapshot, fingerprintAppSourceDirectory, restoreAppSourceSnapshot,
} from '../../../nexus/apps/app-source-snapshot.js';
import { createAppVersionStore, type AppVersionCheckpoint } from '../../../nexus/apps/app-versions.js';
import { consoleAddress, publicAppAddress } from '../../../nexus/apps/console-address.js';
import { createObjectStore } from '../../../storage/object-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-RESTORE-VERSION',
  title: 'Restore an earlier source tree and replay the durable receipt after restart',
  async run(ctx) {
    const root = join(ctx.universeRoot, `restore-${ctx.seed}`);
    const appId = 'notes';
    const environment = 'simulation' as const;
    const sourceRoot = join(root, 'source');
    const apps = join(root, 'apps');
    const mounted = join(apps, appId);
    mkdirSync(join(sourceRoot, 'web'), { recursive: true });
    const git = (...args: string[]) => {
      const result = runGitCommand(sourceRoot, args, {
        env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1',
          GIT_AUTHOR_NAME: ctx.scenarioId, GIT_COMMITTER_NAME: ctx.scenarioId,
          GIT_AUTHOR_EMAIL: `seed-${ctx.seed}@invalid`, GIT_COMMITTER_EMAIL: `seed-${ctx.seed}@invalid`,
          GIT_AUTHOR_DATE: '2026-11-12T00:00:00Z', GIT_COMMITTER_DATE: '2026-11-12T00:00:00Z' },
      });
      strictEqual(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git('init', '-q');
    const lifecycle = createAppLifecycleStore(join(root, 'lifecycle.sqlite'));
    const simulations = createAppSimulationStore(join(root, 'simulation.sqlite'));
    const thumbnails = createObjectStore({ provider: 'local', localDir: join(root, 'objects'), bucket: '', publicBucket: '', prefix: '' });
    const openVersions = () => createAppVersionStore({ databasePath: join(root, 'versions.sqlite'), lifecycle, simulations, thumbnails });
    const versions = openVersions();
    const source = (deploymentId: string) => ({
      appSlug: appId, deploymentId, sourceRoot, objectStore: thumbnails,
      record: (entry: { kind: string }) => ctx.recorder.event(entry.kind, { deploymentId }),
    });
    let interrupt = true;
    let attempt = 0;
    // Git and static export are fixture adapters for the service's caller-owned materialize hook.
    const openRestore = () => createAppRestoreService({
      databasePath: join(root, 'restore.sqlite'), lifecycle, simulations, versions, thumbnails,
      now: () => new Date('2026-11-13T00:00:00Z'),
      id: () => `seed${ctx.seed}try${++attempt}`,
      materialize(target, next) {
        const revision = restoreAppSourceSnapshot({ ...source(target.versionId), expectedFingerprint: target.fingerprint });
        if (interrupt) throw new Error('interrupted after staging');
        cpSync(revision.nextBuildInput.sourcePath, mounted, { recursive: true });
        git(`--work-tree=${mounted}`, 'add', '-A');
        git('commit', '-qm', next);
        git('tag', next);
      },
    });
    let restore = openRestore();
    const userSlug = Bun.hash(ctx.scenarioId).toString(16).padStart(20, '0');
    const state = createNexusState({ nexusVersion: 'test', phase: ctx.scenarioId });
    const eventBus = new NexusEventBus();
    state.bus = eventBus;
    const registry = new TabRegistry(state);
    const bearerToken = `${ctx.scenarioId}-${ctx.seed}`;
    const history = '/v1/apps/notes/versions?environment=simulation';
    async function read(path: string, token = bearerToken, mountRoot = apps) {
      const { appHost, issues } = loadNexusAppHost(mountRoot, undefined, undefined, userSlug);
      try {
        deepStrictEqual(issues, []);
        const url = new URL(path, consoleAddress({ kind: 'hosted' }));
        const request = new Request(url, { headers: { host: url.host, authorization: `Bearer ${token}`, 'sec-fetch-site': 'cross-site' } });
        const response = await routeRequest(request, {
          state, eventBus, registry, appHost, metaApi: { bearerToken, noAuth: false },
          appVersionStore: openVersions, appLifecycleSnapshot: slug => lifecycle.snapshot(slug),
          appSimulationSnapshot: slug => simulations.snapshot(slug),
        }, { upgrade: () => false }, null, createDevProxyRuntimeRef());
        if (!response) throw new Error(`Unhandled GET ${path}`);
        return response;
      } finally { appHost.close(); }
    }
    try {
      writeFileSync(join(sourceRoot, 'app.yaml'), `apiVersion: elanous.app/v0
slug: notes
title: Notes
frontend: { kind: static-export, out: web }
roles: { owner: { via: nexus-session }, public: { via: public-read } }
`);
      lifecycle.ensureCreated(createAppLifecycleEvent({ appId, action: 'created', environment, actor: 'user' },
        { id: () => 'created', now: () => new Date('2026-11-12T00:00:00Z') }));
      const sourceKeys = new Map<string, string>();
      for (const n of [1, 2]) {
        const appVersion = `v${n}`;
        const runId = `run-${n}`;
        const receiptId = `receipt-${n}`;
        writeFileSync(join(sourceRoot, 'web/index.html'), `<main>${appVersion}</main>`);
        if (n === 2) writeFileSync(join(sourceRoot, 'web/latest.txt'), 'latest only');
        git('add', 'app.yaml', 'web');
        git('commit', '-qm', appVersion);
        git('tag', appVersion);
        const { fingerprint, objectKey } = createAppSourceSnapshot(source(appVersion));
        sourceKeys.set(appVersion, objectKey);
        const event = createAppLifecycleEvent({
          appId, action: 'simulated', environment, actor: 'system', outcome: 'succeeded',
          appVersion, appFingerprint: fingerprint, receiptId, runId,
        }, { id: () => `event-${n}`, now: () => new Date(`2026-11-12T0${n}:00:00Z`) });
        lifecycle.appendEvent(event);
        simulations.record({ runId,
          events: [{ kind: 'app.sim.step', appId, runId, ts: n, data: { step: 'preview', message: 'ok', receiptId } }],
          receipts: [{ id: receiptId, appId, runId, appFingerprint: fingerprint, outcome: 'passed', summary: appVersion }],
        });
        const key = `apps/notes/versions/${appVersion}/${fingerprint}/${receiptId}.png`;
        thumbnails.put(key, Buffer.from(`preview-${appVersion}`), { contentType: 'image/png' });
        versions.checkpoint(appId, { eventId: event.id, trigger: 'edit', summary: appVersion, thumbnailObjectKey: key });
      }
      const latest = git('rev-parse', 'HEAD');
      const initial = join(root, 'initial');
      cpSync(sourceRoot, join(initial, appId), { recursive: true });
      strictEqual((await read(history, 'foreign', initial)).status, 401);
      const selection = await read(history, bearerToken, initial);
      strictEqual(selection.status, 200);
      const { versions: before } = await selection.json() as { versions: AppVersionCheckpoint[] };
      deepStrictEqual(before.map(v => v.versionId), ['v2', 'v1']);
      const target = before[1]!;
      const request = { requestId: 'restore-request', appId, targetVersionId: target.versionId, environment, actor: 'user' } as const;
      await rejects(restore.restore({ ...request, targetVersionId: 'stale' }), { code: 'target-not-found' });
      await rejects(restore.restore({ ...request, appId: 'foreign' }), { code: 'target-not-found' });
      // Leave only a different tree under the selected deployment's source prefix.
      const key = sourceKeys.get(target.versionId)!;
      const saved = join(root, 'original.json');
      thumbnails.get(key, saved);
      thumbnails.delete(key);
      createAppSourceSnapshot(source(target.versionId));
      await rejects(restore.restore(request), { code: 'materialize-failed', message: /fingerprints differ/ });
      thumbnails.put(key, readFileSync(saved), { contentType: 'application/json' });
      await rejects(restore.restore(request), { code: 'materialize-failed', message: /interrupted after staging/ });
      strictEqual(git('rev-parse', 'HEAD'), latest);
      deepStrictEqual(versions.list(appId), before);
      strictEqual(lifecycle.events(appId).length, 3);
      restore.close();
      interrupt = false;
      restore = openRestore();
      const result = await restore.restore(request);
      const { checkpoint, event } = result;
      strictEqual(result.replayed, false);
      strictEqual(result.restoredFromVersionId, target.versionId);
      strictEqual(result.restoredFromFingerprint, target.fingerprint);
      strictEqual(event.action, 'restored');
      strictEqual(event.actor, 'user');
      strictEqual(checkpoint.trigger, 'restore');
      strictEqual(checkpoint.eventId, event.id);
      strictEqual(checkpoint.versionId, event.appVersion);
      strictEqual(checkpoint.receiptId, event.receiptId);
      strictEqual(checkpoint.fingerprint, target.fingerprint);
      strictEqual(event.appFingerprint, fingerprintAppSourceDirectory(mounted));
      const head = git('rev-parse', 'HEAD');
      notStrictEqual(head, latest);
      strictEqual(git('rev-parse', checkpoint.versionId), head);
      strictEqual(git('rev-parse', 'HEAD^'), latest);
      strictEqual(git('rev-parse', 'v2'), latest);
      strictEqual(git('rev-parse', 'HEAD^{tree}'), git('rev-parse', 'v1^{tree}'));
      restore.close();
      restore = openRestore();
      deepStrictEqual(await restore.restore(request), { ...result, replayed: true });
      await rejects(restore.restore({ ...request, targetVersionId: 'v2' }), { code: 'request-conflict' });
      strictEqual(git('rev-parse', 'HEAD'), head);
      deepStrictEqual(await (await read(history)).json(), { versions: [checkpoint, ...before] });
      const page = await read('/v1/apps');
      strictEqual(page.status, 200);
      const { apps: [app] } = await page.json() as { apps: Array<{
        lifecycle: { latestEvent: unknown; eventCount: number }; simulation: { receipt: string; receipts: unknown[] };
      }> };
      deepStrictEqual(app.lifecycle.latestEvent, event);
      strictEqual(app.lifecycle.eventCount, 4);
      strictEqual(app.simulation.receipt, checkpoint.receiptId);
      const db = new Database(join(root, 'simulation.sqlite'), { readonly: true });
      try {
        const rows = db.query('SELECT receipt_json FROM app_simulation_receipts WHERE app_id = ? ORDER BY rowid').all(appId) as { receipt_json: string }[];
        strictEqual(rows.length, 3);
        const receipt = JSON.parse(rows[2]!.receipt_json);
        deepStrictEqual(app.simulation.receipts, [receipt]);
        strictEqual(receipt.id, checkpoint.receiptId);
        strictEqual(receipt.runId, event.runId);
        strictEqual(receipt.appFingerprint, target.fingerprint);
        strictEqual(receipt.outcome, 'passed');
      } finally { db.close(); }
      const preview = await read(publicAppAddress({ appSlug: appId, userSlug }));
      strictEqual(preview.status, 200);
      strictEqual((await preview.text()).includes(git('show', 'v1:web/index.html')), true);
      thumbnails.get(checkpoint.thumbnailObjectKey, join(root, 'preview.png'));
      strictEqual(readFileSync(join(root, 'preview.png'), 'utf8'), 'preview-v1');
      ctx.recorder.event('app.restore.proved', { from: target.versionId, to: checkpoint.versionId, head, receipt: checkpoint.receiptId });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    } finally { restore.close(); versions.close(); simulations.close(); lifecycle.close(); }
  },
}];
