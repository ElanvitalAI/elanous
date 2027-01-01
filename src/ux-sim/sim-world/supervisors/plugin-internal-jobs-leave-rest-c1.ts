// Exercise the legacy inventory and the three existing job paths.
import { simWorldScenarios as weeklyScenarios } from './plugin-internal-jobs-leave-rest-w2.js';
import { join, resolve } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { handlePluginsGet, handlePluginsIndexGet } from '../../../nexus/api/plugins-market.js';
import { listInstalledPlugins } from '../../../plugins/install/plugin-install.js';
import { runPluginGapAutoInstall } from '../../../plugins/install/plugin-gap.js';
import { evaluateChainStewardReplay } from '../../../domains/chain-steward-eval.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = requirePwa('react');
const { createRoot } = requirePwa('react-dom/client');
const pwaFile = (path: string) => fileURLToPath(new URL(`../../../../apps/pwa/src/${path}`, import.meta.url));
const { createNexusClient } = requirePwa(pwaFile('nexus/client.ts'));
const { StudioMarketView } = requirePwa(pwaFile('app/space/market/studio-market-view.tsx'));
const { MarketBrowseView } = requirePwa(pwaFile('app/space/market/MarketBrowseView.tsx'));
const { DaemonContext } = requirePwa(pwaFile('components/providers/DaemonProvider.tsx'));

const INTERNAL_JOBS = ['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup'] as const;

function productPluginList(root: string): { status: number | null; error?: string; names?: string[]; stderr?: string } {
  const result = spawnElanousSync(['plugin', 'list', '--json'], {
    cwd: repo,
    stateDir: root,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ELANOUS_CONFIG_DIR: root },
  });
  if (result.error || result.status !== 0 || String(result.stderr ?? '').trim()) {
    return { status: result.status, error: result.error?.message ?? 'non-zero exit', stderr: String(result.stderr ?? '') };
  }
  try {
    const rows = JSON.parse(String(result.stdout)) as Array<{ name?: unknown }>;
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row.name !== 'string')) return { status: result.status, error: 'invalid plugin list JSON' };
    return { status: result.status, names: rows.map(row => row.name as string), stderr: String(result.stderr ?? '') };
  } catch {
    return { status: result.status, error: 'invalid plugin list JSON', stderr: String(result.stderr ?? '') };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLUGIN-INTERNAL-JOBS-LEAVE-REST-C1',
  title: 'Previously identified internal job behavior remains available',
  async run(ctx) {
    // not-policy: fixture versions, sequence, artifact size, digest length and HTTP codes model the API contract.
    const legacyRoot = join(ctx.universeRoot, 'legacy');
    const names = ['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup', 'ordinary-plugin'];
    for (const name of names) {
      const dir = join(legacyRoot, 'plugins', 'legacy-market', name, '1.0.0');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: name, name, version: '1.0.0', main: './plugin.ts', capabilities: [], contributes: {} }));
    }
    // The old installation includes the product's registration ledger as well as package folders.
    writeFileSync(join(legacyRoot, 'plugins', 'installed.json'), JSON.stringify(names.map(name => ({ market: 'legacy-market', name, version: '1.0.0' }))));
    const marketDir = join(legacyRoot, 'markets', 'legacy-market');
    mkdirSync(marketDir, { recursive: true });
    writeFileSync(join(marketDir, 'marketplace.json'), JSON.stringify({ name: 'legacy-market', interface: { displayName: 'Legacy' }, sequence: 1, plugins: names.map(name => ({ name, version: '1.0.0', source: { source: 'local' }, artifact: { key: 'fixture.tgz', bytes: 1, sha256: 'a'.repeat(64) }, 'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } } })) }));
    const keys = generateIndexKeyPair();
    const configPath = join(legacyRoot, 'config.json');
    writeFileSync(configPath, JSON.stringify({ market: { trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }] } }));
    writeFileSync(join(marketDir, 'index.sig'), signIndex(readFileSync(join(marketDir, 'marketplace.json')), keys.privateKeyPem, keys.keyId));
    const request = (path: string) => new Request(`http://localhost${path}`, { headers: { authorization: 'Bearer fixture-token', 'sec-fetch-site': 'cross-site' } });
    const auth = { bearerToken: 'fixture-token', noAuth: false };
    const inventory = listInstalledPlugins(legacyRoot);
    if (inventory.length !== names.length) return simWorldFailure('legacy inventory missing', JSON.stringify(inventory));
    // The product's own CLI entry is the job-list door. It must hide only the three internal jobs,
    // while leaving the old installation and its ordinary plugin intact.
    const productList = productPluginList(legacyRoot);
    if (productList.status !== 0 || JSON.stringify(productList.names) !== JSON.stringify(['ordinary-plugin']))
      return simWorldFailure('product plugin list incorrect', JSON.stringify(productList));
    const response = handlePluginsGet(request('/v1/plugins'), auth, legacyRoot);
    const visible = await response.json() as Array<{ name: string }>;
    const index = handlePluginsIndexGet(request('/v1/plugins/index'), auth, legacyRoot, configPath);
    const markets = await index.json() as { markets: Array<{ plugins: Array<{ name: string }> }> };
    if (response.status !== 200 || index.status !== 200 || visible.map(p => p.name).join(',') !== 'ordinary-plugin' || markets.markets[0]?.plugins.map(p => p.name).join(',') !== 'ordinary-plugin')
      return simWorldFailure('legacy plugin list incorrect', JSON.stringify({ visible, markets }));
    // Render both marketplace surfaces with their real clients and an old installation.
    const paths: string[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      paths.push(url.pathname);
      if (url.pathname === '/v1/plugins/index') return handlePluginsIndexGet(request(url.pathname), auth, legacyRoot, configPath);
      if (url.pathname === '/v1/plugins') return handlePluginsGet(request(url.pathname), auth, legacyRoot);
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    // not-policy: zero disables the client timeout for the in-process fixture.
    const client = createNexusClient({ baseUrl: 'http://localhost', token: 'fixture-token', fetchImpl, timeoutMs: 0 });
    const catalog = names.map(name => ({ slug: name, title: name, summary: name, description: name,
      version: '1.0.0', category: 'automation', scope: 'public', publisher: 'fixture', permissions: [], desktopSupported: true, installed: true }));
    const catalogPaths: string[] = [];
    const daemon = { client: { fetchJson: async (path: string) => { catalogPaths.push(path); return { items: catalog }; } },
      config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    const host = window.document.querySelector('#root')! as HTMLElement;
    const globals = { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node,
      Event: window.Event, navigator: { language: 'en-US', userAgent: 'Electron' }, IS_REACT_ACT_ENVIRONMENT: true };
    const originals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    const view = createRoot(host);
    try {
      await act(async () => {
        view.render(createElement(DaemonContext.Provider, { value: daemon },
          createElement(MarketBrowseView, {}), createElement(StudioMarketView, { client })));
      });
      // not-policy: bounded polling waits for the screen's asynchronous API reads.
      for (let attempt = 0; attempt < 20 && (!host.querySelector('[data-studio="ordinary-plugin"]') || !host.querySelector('[data-detail-btn="ordinary-plugin"]')); attempt++) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
      }
      if (!paths.includes('/v1/plugins') || !paths.includes('/v1/plugins/index') || !catalogPaths.some(path => path.startsWith('/v1/market/catalog?')) ||
        !host.querySelector('[data-studio="ordinary-plugin"]') || !host.querySelector('[data-detail-btn="ordinary-plugin"]') ||
        names.slice(0, -1).some(name => host.textContent?.includes(name)) || host.querySelector('[role="alert"]') ||
        host.textContent?.includes('Could not load the market'))
        return simWorldFailure('legacy marketplace screen incorrect', JSON.stringify({ paths, catalogPaths, text: host.textContent }));
    } finally {
      await act(async () => { view.unmount(); });
      for (const [key, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
    if (listInstalledPlugins(legacyRoot).length !== names.length || JSON.parse(readFileSync(join(marketDir, 'marketplace.json'), 'utf8')).plugins.length !== names.length)
      return simWorldFailure('server inventory changed', 'The hidden packages must stay in the inventory and market index');
    const cleanRoot = join(ctx.universeRoot, 'plugin-gap');
    if (listInstalledPlugins(cleanRoot).length || listInstalledPlugins(join(ctx.universeRoot, 'weekly-rnd')).length)
      return simWorldFailure('job fixture is not clean', 'The old jobs must not be installed in the job universes');
    const installed: string[] = [];
    const result = await runPluginGapAutoInstall({
      runId: `plugin-gap-${ctx.seed}-${ctx.engine}`,
      stateRoot: cleanRoot,
      event: { kind: 'capability-missing', capability: 'market-data', originalNodeId: 'answer' },
      catalog: [{ id: 'marketplace-market-data', name: 'Market Data', source: 'market', market: 'elanous-official', version: '1.0.0', description: 'Market data', keywords: ['market-data'], capabilities: [{ name: 'market-data' }], requiredCredentials: ['market-data-key'] }],
      readyCredentials: ['market-data-key'],
      install: candidate => { installed.push(candidate.id); },
      rollback: () => {},
      replayOriginalNode: () => ({ ok: true, answer: 'KOSPI 2650', sources: ['https://market-data.example/kospi'] }),
    });
    if (result.terminal !== 'done' || installed.join(',') !== 'marketplace-market-data' || result.replay?.answer !== 'KOSPI 2650' || result.replay?.sources?.join(',') !== 'https://market-data.example/kospi') {
      return simWorldFailure(`plugin-gap terminal=${result.terminal} installed=${installed.join(',')}`, 'plugin-gap behavior changed');
    }
    const steward = evaluateChainStewardReplay(join(repo, 'plugins/market-chain-steward'), 'graphs/loop-agents/market-chain-steward', 'graphs/triggers', [
      { tick: 1, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'one' },
      { tick: 2, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'two' },
      { tick: 3, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'three' },
      { tick: 4, chainId: 'test', outcome: 'inconclusive', regime: 'easing', evidenceRef: 'four' },
    ]);
    if (!steward.lintOk || steward.proposals.length !== 1 || steward.proposals[0]?.cap !== 'L1' || steward.freezes.length !== 1 || !steward.promotionFrozen) {
      return simWorldFailure(`steward proposals=${steward.proposals.length} freezes=${steward.freezes.length}`, 'steward behavior changed');
    }
    const weekly = weeklyScenarios.find(scene => scene.id === 'PLUGIN-INTERNAL-JOBS-LEAVE-REST-W2');
    if (!weekly) return simWorldFailure('weekly R&D scene missing', 'weekly R&D job must remain available');
    const weeklyResult = await weekly.run(ctx);
    if (!weeklyResult.ok) return weeklyResult;
    if (listInstalledPlugins(cleanRoot).some(item => names.slice(0, -1).includes(item.name)) ||
      listInstalledPlugins(join(ctx.universeRoot, 'weekly-rnd')).some(item => names.slice(0, -1).includes(item.name)))
      return simWorldFailure('old job installed during run', 'The bundled jobs must run without an old installation');
    if (listInstalledPlugins(legacyRoot).map(item => item.name).sort().join(',') !== [...INTERNAL_JOBS, 'ordinary-plugin'].sort().join(','))
      return simWorldFailure('product job run changed legacy inventory', 'Internal jobs must remain installed after the product entry and all three job paths run');
    ctx.recorder.event('internal-jobs', { productEntry: 'plugin list', productList: productList.names, pluginGap: result.terminal, proposals: steward.proposals.length, freezes: steward.freezes.length });
    return { ok: true };
  },
}];
