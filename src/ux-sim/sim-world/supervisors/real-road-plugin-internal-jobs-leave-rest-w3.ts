// The legacy plugin folders and ledger are outside state, not a seeded command result.
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { routeRequest, startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetUserConfig } from '../../../user-config.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldScenarios as originalScenarios } from './plugin-internal-jobs-leave-rest-w3.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const jobs = ['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup'];
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REAL-ROAD-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3',
  title: 'Installed plugin lists after upgrading an old installation',
  async run(ctx) {
    for (const old of [false, true]) {
      const root = join(ctx.universeRoot, old ? 'old' : 'fresh');
      mkdirSync(root, { recursive: true });
      const ledger = [...jobs, 'ordinary-plugin'].map(name => ({ name, market: 'local', version: '1.0.0' }));
      if (old) {
        for (const row of ledger) {
          const dir = join(root, 'plugins', row.market, row.name, row.version);
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: row.name, version: row.version, main: './plugin.ts' }));
        }
        writeFileSync(join(root, 'plugins', 'installed.json'), JSON.stringify(ledger));
      }
      const cli = spawnElanousSync(['plugin', 'list', '--json'], {
        cwd: repo, stateDir: root, encoding: 'utf8', timeout: 60000,
      });
      if (cli.error || cli.status !== 0 || String(cli.stderr ?? '').trim()) return simWorldFailure(`CLI status=${cli.status} error=${cli.error?.message ?? 'none'} stderr=${cli.stderr ?? ''}`, 'plugin list error');
      let cliRows: unknown;
      try { cliRows = JSON.parse(String(cli.stdout)); } catch { return simWorldFailure(`CLI output=${cli.stdout}`, 'invalid CLI list'); }
      const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
      const bus = new NexusEventBus(); state.bus = bus;
      const opts = { state, registry: new TabRegistry(state), eventBus: bus, metaApi: { bearerToken: 'sim-token', noAuth: false }, pluginStateRoot: root };
      const response = await routeRequest(new Request('http://localhost/v1/plugins', { headers: { authorization: 'Bearer sim-token', 'sec-fetch-site': 'cross-site' } }), opts, { requestIP: () => ({ address: '203.0.113.1' }) } as never, null, createDevProxyRuntimeRef());
      if (!response || response.status !== 200) return simWorldFailure(`HTTP status=${response?.status}`, 'plugin list API error');
      const apiRows: unknown = await response.json();
      const expected = old ? ['ordinary-plugin'] : [];
      for (const [source, rows] of [['CLI', cliRows], ['API', apiRows]] as const) {
        if (!Array.isArray(rows) || rows.some(row => !row || typeof row.name !== 'string') || JSON.stringify(rows.map(row => row.name)) !== JSON.stringify(expected))
          return simWorldFailure(`${source} ${old ? 'old' : 'fresh'} rows=${JSON.stringify(rows)}`, 'internal jobs visible or list has holes');
      }
      if (old && readFileSync(join(root, 'plugins', 'installed.json'), 'utf8') !== JSON.stringify(ledger))
        return simWorldFailure('legacy ledger changed', 'installation was altered');
    }
    const legacy = join(ctx.universeRoot, 'legacy');
    const plugins = ['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup', 'ordinary-plugin'];
    for (const name of plugins) {
      const dir = join(legacy, 'plugins', 'legacy-market', name, '1.0.0');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: name, name, version: '1.0.0', main: './plugin.ts', capabilities: [], contributes: {} }));
    }
    const ledger = join(legacy, 'plugins', 'installed.json');
    writeFileSync(ledger, JSON.stringify(plugins.map(name => ({ market: 'legacy-market', name, version: '1.0.0' }))));
    const before = readFileSync(ledger, 'utf8');
    const cli = (root: string, json: boolean) => spawnElanousSync(
      [`--test=${root}`, 'plugin', 'list', ...(json ? ['--json'] : [])],
      { cwd: repo, stateDir: root, encoding: 'utf8', env: { ...process.env, ELANOUS_CONFIG_DIR: root }, timeout: 60_000 }) as import('node:child_process').SpawnSyncReturns<string>;
    const oldJson = cli(legacy, true);
    if (oldJson.status !== 0 || oldJson.error || /plugin list failed/i.test(oldJson.stderr))
      return simWorldFailure('old install command failed', JSON.stringify({ status: oldJson.status, stderr: oldJson.stderr }));
    let names: unknown;
    try { names = (JSON.parse(oldJson.stdout) as Array<{ name: string }>).map(item => item.name); }
    catch { return simWorldFailure('old install command returned invalid JSON', oldJson.stdout); }
    if (JSON.stringify(names) !== '["ordinary-plugin"]')
      return simWorldFailure('old install command exposes internal jobs or gaps', JSON.stringify(names));
    const oldText = cli(legacy, false);
    if (oldText.status !== 0 || oldText.error || /plugin list failed/i.test(oldText.stderr) || oldText.stdout.trim() !== 'ordinary-plugin@1.0.0 (legacy-market)')
      return simWorldFailure('old install text list incorrect', JSON.stringify({ status: oldText.status, stdout: oldText.stdout, stderr: oldText.stderr }));
    if (readFileSync(ledger, 'utf8') !== before)
      return simWorldFailure('legacy inventory was changed', 'The list must not remove the jobs from the ledger');
    const fresh = join(ctx.universeRoot, 'fresh');
    mkdirSync(fresh, { recursive: true });
    const newJson = cli(fresh, true);
    if (newJson.status !== 0 || newJson.error || /plugin list failed/i.test(newJson.stderr) || newJson.stdout.trim() !== '[]')
      return simWorldFailure('fresh install command incorrect', JSON.stringify({ status: newJson.status, stdout: newJson.stdout, stderr: newJson.stderr }));
    // An old signed market is external persisted state, not a response substituted for the app.
    const keys = generateIndexKeyPair();
    for (const root of [fresh, legacy]) {
      const market = join(root, 'markets', 'legacy-market');
      mkdirSync(market, { recursive: true });
      const bytes = Buffer.from(JSON.stringify({ name: 'legacy-market', interface: { displayName: 'Legacy' }, sequence: 1,
        plugins: plugins.map(name => ({ name, version: '1.0.0', source: { source: 'local' }, artifact: { key: 'fixture.tgz', bytes: 1, sha256: 'a'.repeat(64) }, 'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } })) }));
      writeFileSync(join(market, 'marketplace.json'), bytes);
      writeFileSync(join(market, 'index.sig'), signIndex(bytes, keys.privateKeyPem, keys.keyId));
      writeFileSync(join(root, 'config.json'), JSON.stringify({ market: { trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }] } }));
    }
    const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
    const { act, createElement } = requirePwa('react');
    const { createRoot } = requirePwa('react-dom/client');
    const pwaFile = (path: string) => fileURLToPath(new URL(`../../../../apps/pwa/src/${path}`, import.meta.url));
    const Page = requirePwa(pwaFile('app/space/market/page.tsx')).default;
    const { NexusProvider } = requirePwa(pwaFile('nexus/hooks/use-nexus-context.tsx'));
    const { createNexusClient } = requirePwa(pwaFile('nexus/client.ts'));
    const { DaemonContext } = requirePwa(pwaFile('components/providers/DaemonProvider.tsx'));
    const { DaemonClient } = requirePwa(pwaFile('lib/daemon-client.ts'));
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    const globals = { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
      navigator: { language: 'en-US', userAgent: 'Electron' }, IS_REACT_ACT_ENVIRONMENT: true };
    const originals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    try {
      for (const [label, install] of [['fresh', fresh], ['old', legacy]] as const) {
        setElanousConfigDir(install); resetUserConfig();
        const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
        const eventBus = new NexusEventBus(); state.bus = eventBus;
        const server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus, pluginStateRoot: install,
          metaApi: { bearerToken: 'fixture-token', noAuth: false }, startPort: simkitPorts()[0]!, portRange: 1 });
        const host = window.document.querySelector('#root')! as HTMLElement;
        const view = createRoot(host);
        try {
          const client = createNexusClient({ baseUrl: server.url, token: 'fixture-token' });
          const daemonClient = new DaemonClient({ baseUrl: server.url, token: 'fixture-token', provider: '' });
          const daemon = { client: daemonClient, config: { baseUrl: server.url, token: 'fixture-token', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
          await act(async () => { view.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(NexusProvider, { client }, createElement(Page)))); });
          for (let attempt = 0; attempt < 100 && !host.querySelector('[data-studio="ordinary-plugin"]'); attempt++)
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
          const rows = [...host.querySelectorAll('[data-studio]')].map(row => row.getAttribute('data-studio'));
          const text = host.textContent ?? '';
          if (JSON.stringify(rows) !== '["ordinary-plugin"]' || plugins.slice(0, 3).some(name => text.includes(name)) ||
              host.querySelector('[role="alert"]') || /Could not load the market|마켓 서버에 연결되지 않았습니다|Loading the market/.test(text))
            return simWorldFailure(`${label} app plugin screen incorrect`, JSON.stringify({ rows, text }));
        } finally { await act(async () => { view.unmount(); }); server.stop(); }
      }
    } finally {
      resetElanousConfigDir(); resetUserConfig();
      for (const [key, descriptor] of Object.entries(originals)) descriptor ? Object.defineProperty(globalThis, key, descriptor) : Reflect.deleteProperty(globalThis, key);
    }
    const original = originalScenarios[0];
    if (!original) return simWorldFailure('original scene missing', 'The previous regression checks must remain');
    const originalRoot = mkdtempSync(join(ctx.universeRoot, 'original-'));
    try {
      const originalResult = await original.run({ ...ctx, universeRoot: originalRoot });
      if (!originalResult.ok) return originalResult;
    } finally {
      rmSync(originalRoot, { recursive: true, force: true });
    }
    ctx.recorder.event('real-plugin-command', { oldJson: names, oldText: oldText.stdout.trim(), fresh: newJson.stdout.trim() });
    return { ok: true };
  },
}];
