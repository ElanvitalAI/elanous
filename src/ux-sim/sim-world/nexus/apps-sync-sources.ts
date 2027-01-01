import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  appSourceSnapshotObjectKey,
  createAppSourceSnapshot,
  restoreAppSourceSnapshot,
  AppSourceSnapshotError,
} from '../../../nexus/apps/app-source-snapshot.js';
import {
  computeFilesDigest,
  forkTemplateToApp,
  proposeTemplateUpdate,
  type SharedTemplateSnapshot,
  type TemplateSimulationRunner,
} from '../../../nexus/apps/app-template-fork.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type MemoryObjectStore = {
  put: (key: string, body: string) => void;
  head: (key: string) => { exists: boolean };
  get: (key: string, destination: string) => void;
  list: (prefix: string) => string[];
};

function memoryObjectStore(): MemoryObjectStore {
  const objects = new Map<string, string>();
  return {
    put(key, body) { objects.set(key, body); },
    head(key) { return { exists: objects.has(key) }; },
    get(key, destination) {
      const body = objects.get(key);
      if (body === undefined) throw new Error(`missing object: ${key}`);
      writeFileSync(destination, body);
    },
    list(prefix) { return [...objects.keys()].filter((key) => key.startsWith(prefix)); },
  };
}

function recordLedger(): void {}

function template(version: string, files: Record<string, string>): SharedTemplateSnapshot {
  return {
    templateId: 'tpl-sync-proof',
    version,
    sourceAuthor: 'member-a',
    files,
    simulationReceipt: {
      passed: true,
      receiptDigest: `receipt-${version}`,
      simEngineVersion: 'sim-2.0',
      summary: 'verified',
    },
  };
}

const passingSimulation: TemplateSimulationRunner = (files) => ({
  passed: true,
  receiptDigest: computeFilesDigest(files).slice(0, 16),
  simEngineVersion: 'sim-2.0',
  summary: 'verified',
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APPS-SYNC-SOURCES',
    title: 'Private files cannot enter app source snapshots',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'app');
      mkdirSync(root, { recursive: true });
      let uploads = 0;
      const store = { put: () => { uploads++; }, head: () => ({ exists: false }), get: () => undefined, list: () => [] };
      for (const name of ['data.sqlite', 'run.log']) {
        const source = join(root, name);
        writeFileSync(source, 'private data');
        let error: unknown;
        try { createAppSourceSnapshot({ appSlug: 'app', deploymentId: 'v1', sourceRoot: root, objectStore: store, record: recordLedger }); }
        catch (caught) { error = caught; }
        if (!(error instanceof AppSourceSnapshotError) || error.code !== 'secret-found' || error.message !== `source contains a private file: ${name}` || uploads !== 0) {
          return simWorldFailure(`Expected ${name} refused by name with zero uploads; observed ${error instanceof Error ? error.message : 'no refusal'} and ${uploads} uploads`);
        }
        unlinkSync(source);
      }
      return { ok: true };
    },
  },
  {
    id: 'APPS-SYNC-SOURCES-C1',
    title: 'A member can restore an app revision on a second computer and preview it',
    async run(ctx) {
      const computerA = join(ctx.universeRoot, 'computer-a', 'app');
      const computerB = join(ctx.universeRoot, 'computer-b', 'app');
      mkdirSync(join(computerA, 'out'), { recursive: true });
      mkdirSync(computerB, { recursive: true });
      writeFileSync(join(computerA, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: synced-app\ntitle: Synced App\n');
      writeFileSync(join(computerA, 'out', 'index.html'), '<main>version one preview</main>');
      const store = memoryObjectStore();
      const v1 = createAppSourceSnapshot({ appSlug: 'synced-app', deploymentId: 'v1', sourceRoot: computerA, includeStaticExport: true, objectStore: store, record: recordLedger });
      writeFileSync(join(computerA, 'app.yaml'), 'apiVersion: elanous.app/v0\nslug: synced-app\ntitle: Synced App v2\n');
      const v2 = createAppSourceSnapshot({ appSlug: 'synced-app', deploymentId: 'v2', sourceRoot: computerA, includeStaticExport: true, objectStore: store, record: recordLedger });
      const restored = restoreAppSourceSnapshot({ appSlug: 'synced-app', deploymentId: 'v1', expectedFingerprint: v1.fingerprint, sourceRoot: computerB, includeStaticExport: true, objectStore: store, record: recordLedger });
      const preview = readFileSync(join(restored.nextBuildInput.sourcePath, 'out', 'index.html'), 'utf8');
      if (v1.objectKey !== appSourceSnapshotObjectKey('synced-app', 'v1', v1.fingerprint)
        || v1.fingerprint === v2.fingerprint
        || !store.head(v2.objectKey).exists
        || restored.nextBuildInput.sourceRevisionId !== 'v1'
        || preview !== '<main>version one preview</main>') {
        return simWorldFailure('The second computer did not receive both immutable versions with a previewable restored export');
      }
      return { ok: true };
    },
  },
  {
    id: 'APPS-SYNC-SOURCES-C2',
    title: 'Private source files are refused before upload with a named notice',
    async run(ctx) {
      const store = memoryObjectStore();
      for (const [name, contents] of [
        ['.env.local', 'TOKEN=abc'],
        ['database.sqlite', 'sqlite bytes'],
        ['server.log', 'request log'],
      ] as const) {
        const root = join(ctx.universeRoot, 'private-files', name.replaceAll('.', '-'));
        mkdirSync(root, { recursive: true });
        const path = join(root, name);
        writeFileSync(path, contents);
        let error: unknown;
        try { createAppSourceSnapshot({ appSlug: 'private-files', deploymentId: 'v1', sourceRoot: root, objectStore: store, record: recordLedger }); }
        catch (caught) { error = caught; }
        if (!(error instanceof AppSourceSnapshotError) || error.code !== 'secret-found' || !error.message.includes(name) || store.list('apps/private-files/source/').length !== 0) {
          return simWorldFailure(`Expected ${name} to be left out with a named notice and zero uploaded objects`);
        }
        unlinkSync(path);
      }
      return { ok: true };
    },
  },
  {
    id: 'APPS-SYNC-SOURCES-C3',
    title: 'A conflicting source keeps both versions until the build choice is made',
    async run() {
      const base = template('1.0.0', { 'screen.ts': 'export const title = "base";' });
      const app = forkTemplateToApp({ template: base, appSlug: 'conflicted-app', ownerId: 'member-a', runSimulation: passingSimulation }).app!;
      const local = { ...app, files: { 'screen.ts': 'export const title = "computer-a";' } };
      const upstream = template('2.0.0', { 'screen.ts': 'export const title = "computer-b";' });
      const proposal = proposeTemplateUpdate({ app: local, upstream, runSimulation: passingSimulation });
      const conflict = proposal.conflicts[0];
      if (proposal.status !== 'needs_conflict_choice' || proposal.canApply || !conflict
        || conflict.local !== 'export const title = "computer-a";'
        || conflict.upstream !== 'export const title = "computer-b";'
        || proposal.candidateFiles['screen.ts'] !== 'export const title = "computer-a";') {
        return simWorldFailure('The app card did not preserve both source versions and ask which one to build');
      }
      return { ok: true };
    },
  },
];
