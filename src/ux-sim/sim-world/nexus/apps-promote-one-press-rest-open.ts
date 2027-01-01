// Partial evidence: confirmation on the detail page and idempotence in the real promotion entry.
// This does not establish that a card publishes the checked source to visitors.
import { createRequire } from 'node:module';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strictEqual } from 'node:assert';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createInstantAppStore } from '../../../instant-apps/store.js';
import { createAppSimulationStore } from '../../../nexus/apps/app-simulation-db.js';
import { createAppSimulationRoute } from '../../../nexus/apps/app-simulation-route.js';
import { createAppPromoteRoute } from '../../../nexus/apps/app-promote.js';
import { createAppLifecycleStore } from '../../../nexus/apps/app-db.js';
import { withAppSourceLock } from '../../../nexus/apps/app-source-snapshot.js';
import { fingerprintAppSourceDirectory } from '../../../nexus/apps/app-source-snapshot.js';
import { instantAppsPolicy } from '../../../instant-apps/abilities.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { makeDesignLink } from '../../../nexus/api/design-link.js';
import { simWorldScenarios as promotionScenarios } from './apps-promote-one-press.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-PROMOTE-ONE-PRESS-REST-OPEN',
  title: 'Promotion confirmation and duplicate requests',
  async run(ctx) {
    const promotion = promotionScenarios[0];
    if (!promotion) return simWorldFailure('Required promotion scenario is missing');
    const promotionResult = await promotion.run(ctx);
    if (!promotionResult.ok) return promotionResult;
    const oldConfig = getElanousConfigDirOverride();
    const keys = ['window', 'navigator', 'document', 'IS_REACT_ACT_ENVIRONMENT'];
    const old = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const set = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    let tree: any;
    try {
      const root = join(ctx.universeRoot, `card-publish-${ctx.seed}`);
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });
      setElanousConfigDir(join(root, 'config'));
      const artifactRoot = join(root, 'artifact');
      mkdirSync(join(artifactRoot, 'out'), { recursive: true });
      writeFileSync(join(artifactRoot, 'app.yaml'), 'slug: demo\n');
      writeFileSync(join(artifactRoot, 'out', 'index.html'), '<html>before</html>');
      const simulations = createAppSimulationStore(join(root, 'artifact-simulation.sqlite'));
      try {
        let mutate = true;
        const simulate = createAppSimulationRoute({ store: simulations, authorize: () => true, hasApp: () => true, publish: () => {},
          fingerprintApp: () => fingerprintAppSourceDirectory(artifactRoot),
          fingerprintArtifact: () => fingerprintAppSourceDirectory(artifactRoot, { includeGeneratedFiles: true }),
          runSimulation: () => {
            if (mutate) writeFileSync(join(artifactRoot, 'out', 'index.html'), '<html>after</html>');
            return { runId: 'artifact-run', events: [{ kind: 'app.sim.step', appId: 'demo', runId: 'artifact-run', ts: 1, data: { step: 'check', message: 'ok', receiptId: 'artifact-receipt' } }], receipts: [{ id: 'artifact-receipt', appId: 'demo', runId: 'artifact-run', outcome: 'passed', summary: 'ok' }] };
          },
        });
        const request = () => new Request('http://localhost/v1/apps/demo/simulations/run', { method: 'POST' });
        strictEqual((await simulate(request()))?.status, 502, 'changed built output must fail the simulation');
        strictEqual(simulations.snapshot('demo').status, 'not-created');
        mutate = false;
        strictEqual((await simulate(request()))?.status, 200);
        strictEqual(simulations.snapshot('demo').receipts[0]?.artifactFingerprint, fingerprintAppSourceDirectory(artifactRoot, { includeGeneratedFiles: true }), 'the checked artifact must be bound to the receipt');
        const lifecycle = createAppLifecycleStore(join(root, 'artifact-lifecycle.sqlite'));
        try {
          const sourceFingerprint = fingerprintAppSourceDirectory(artifactRoot);
          const route = createAppPromoteRoute({ simulations, lifecycle, hasApp: () => true, authorizeOwner: () => true,
            currentFingerprint: () => fingerprintAppSourceDirectory(artifactRoot),
            currentArtifactFingerprint: () => fingerprintAppSourceDirectory(artifactRoot, { includeGeneratedFiles: true }),
            withSourceLock: (slug, run) => withAppSourceLock(slug, artifactRoot, run), config: () => ({}) });
          writeFileSync(join(artifactRoot, 'out', 'index.html'), '<html>tampered</html>');
          const response = await route(new Request('http://localhost/v1/apps/demo/promote', { method: 'POST',
            headers: { 'content-type': 'application/json' }, body: JSON.stringify({ appId: 'demo', fingerprint: sourceFingerprint, receiptId: 'artifact-receipt' }) }));
          strictEqual(response?.status, 409, 'changed built artifact must not be promoted');
          strictEqual(lifecycle.snapshot('demo'), null, 'stale artifact must not write a live lifecycle');
        } finally { lifecycle.close(); }
      } finally { simulations.close(); }
      // The real simulation route must pass the checked app directory to its declared runner.
      const declaredRoot = join(root, 'declared');
      mkdirSync(declaredRoot);
      writeFileSync(join(declaredRoot, 'app.yaml'), `apiVersion: elanous.app/v0\nslug: demo\ntitle: Demo\nfrontend: { kind: static-export, out: out }\nroles: { owner: { via: nexus-session } }\ntables:\n  notes:\n    columns:\n      id: { type: text, primary: true }\nrpc:\n  add:\n    sql: INSERT INTO notes (id) VALUES (:id)\n    params: { id: { type: text } }\n    allow: [owner]\nsimulate:\n  scenarios:\n    - name: screen\n      steps: [{ rpc: add, as: owner, params: { id: n1 } }]\n      expect: [{ screen-text: Ready }]\n`);
      const declaredStore = createAppSimulationStore(join(root, 'declared-simulation.sqlite'));
      try {
        let seen: string | undefined;
        const runId = 'declared-run', receiptId = 'declared-receipt';
        const result = { runId, events: [{ kind: 'app.sim.step' as const, appId: 'demo', runId, ts: 1, data: { step: 'check', message: 'ok', receiptId } }],
          receipts: [{ id: receiptId, appId: 'demo', runId, outcome: 'passed' as const, summary: 'ok' }] };
        const route = createAppSimulationRoute({ store: declaredStore, authorize: () => true, hasApp: () => true, publish: () => {}, observeError: error => { throw error; },
          appSourceRoot: () => declaredRoot, runDeclaredSimulation: async (_slug, directory) => {
            seen = directory;
            return { appSlug: 'demo', passed: true, networkEvidence: { sandboxEstablished: true, externalNetworkAttempts: 0, blockedNetworkAttempts: 0, unmeasuredCount: 0 },
              scenarios: [{ name: 'screen', passed: true, failedExpectations: [], networkSandboxEstablished: true, externalNetworkAttempts: 0,
                blockedNetworkAttempts: 0, unmeasuredCount: 0, externalNetworkEvents: [], evidence: { events: [], tableRows: {}, screenText: 'Ready' }, result }] };
          } });
        strictEqual((await route(new Request('http://localhost/v1/apps/demo/simulations/run', { method: 'POST' })))?.status, 200);
        strictEqual(seen, declaredRoot, 'simulation must send the checked app directory to the declared runner');
      } finally { declaredStore.close(); }
      const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
      strictEqual(store.save('demo', 'Demo', '<html>old visitor page</html>').ok, true);
      strictEqual(store.preview('demo', '<html>new checked page</html>').ok, true);
      const credential = crypto.randomUUID();
      const opts = { metaApi: { bearerToken: credential, noAuth: false }, appCatalogRoot: root,
        appHost: { slugs: [], getManifest: () => undefined, handle: () => undefined }, appLifecycleSnapshots: () => [],
        appVersionStore: () => ({ list: () => [], close: () => {} }) } as never;
      const server = { requestIP: () => ({ address: '127.0.0.1' }) } as never;
      const door = (path: string, init?: RequestInit) => routeRequest(new Request(`http://127.0.0.1${path}`, init), opts, server, null, createDevProxyRuntimeRef());
      const link = makeDesignLink({ folder: '', app: 'demo' });
      const opened = await door(`/app-link/${link.key}`);
      strictEqual(opened?.status, 303);
      const cookie = opened!.headers.get('set-cookie')!.split(';')[0]!;
      const visitor = async () => {
        const res = await door('/v1/instant-apps/demo', { headers: { cookie } });
        strictEqual(res?.status, 200);
        return (await res!.json() as { page: string }).page;
      };
      strictEqual(await visitor(), '<html>old visitor page</html>');
      const listing = await door('/v1/my-apps', { headers: { authorization: `Bearer ${credential}` } });
      strictEqual(listing?.status, 200, `list: ${await listing?.text()}`);
      let answer: boolean | undefined = false, questions = 0, posts = 0;
      set('window', { addEventListener() {}, removeEventListener() {}, confirm: () => { questions++; return answer; } });
      set('navigator', { language: 'en-US', userAgent: 'browser', platform: 'linux', clipboard: { writeText: async () => {} } });
      set('document', { visibilityState: 'visible' });
      set('IS_REACT_ACT_ENVIRONMENT', true);
      const { createElement, act } = requirePwa('react');
      const { create } = requirePwa('react-test-renderer');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
      const { MyAppsRow } = await import('../../../../apps/pwa/src/components/my-apps/MyAppsRow.js');
      const client = { fetchJson: async (path: string, init?: RequestInit) => {
        if (init?.method === 'POST') posts++;
        const headers = new Headers(init?.headers); headers.set('authorization', `Bearer ${credential}`);
        const response = await door(path, { ...init, headers });
        if (!response?.ok) throw new Error(`HTTP ${response?.status}`);
        return response.json();
      } };
      const value = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig() {}, sessionId: '', setSessionId() {} };
      await act(async () => { tree = create(createElement(DaemonContext.Provider, { value }, createElement(MyAppsRow))); });
      const text = (node: any): string => typeof node === 'string' ? node : typeof node === 'number' ? String(node) : (node.children ?? []).map(text).join('');
      const button = () => tree.root.findAllByType('button').find((node: any) => text(node) === 'Publish');
      strictEqual(text(tree.root).includes('Version 1'), true, `initial card: ${text(tree.root)}`);
      strictEqual(text(tree.root).includes('http://127.0.0.1/app/apps/run/?app=demo'), true);
      await act(async () => { button().props.onClick(); });
      strictEqual(questions, 1); strictEqual(posts, 0);
      strictEqual(await visitor(), '<html>old visitor page</html>');
      answer = undefined;
      await act(async () => { button().props.onClick(); });
      strictEqual(questions, 2); strictEqual(posts, 0);
      strictEqual(await visitor(), '<html>old visitor page</html>');
      // Corruption after the card was read must be refused by the real publish route.
      writeFileSync(join(root, 'instant-apps', 'demo', 'v2.html'), '<html>tampered</html>');
      answer = true;
      await act(async () => { button().props.onClick(); });
      strictEqual(questions, 3); strictEqual(posts, 1);
      strictEqual(await visitor(), '<html>old visitor page</html>');
      strictEqual(text(tree.root).includes('Could not complete the action.'), true);
      writeFileSync(join(root, 'instant-apps', 'demo', 'v2.html'), '<html>new checked page</html>');
      await act(async () => { const publish = button(); publish.props.onClick(); publish.props.onClick(); });
      strictEqual(questions, 4); strictEqual(posts, 2);
      strictEqual(await visitor(), '<html>new checked page</html>');
      strictEqual(text(tree.root).includes('Version 2'), true);
      strictEqual(text(tree.root).includes('http://127.0.0.1/app/apps/run/?app=demo'), true);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? (error.stack ?? error.message).replaceAll('\n', ' | ') : String(error)); }
    finally {
      if (tree) tree.unmount();
      if (oldConfig) setElanousConfigDir(oldConfig); else resetElanousConfigDir();
      for (const key of keys) { const descriptor = old[key]; if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
    }
  },
}];
