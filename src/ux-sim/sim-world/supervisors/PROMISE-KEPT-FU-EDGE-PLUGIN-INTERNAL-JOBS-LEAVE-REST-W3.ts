import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetUserConfig } from '../../../user-config.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldScenarios as fuScenes } from './fu-edge-plugin-internal-jobs-leave-rest-w3.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const INTERNAL_JOBS = ['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup'] as const;
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = requirePwa('react');
const { createRoot } = requirePwa('react-dom/client');
const pwaFile = (path: string) => fileURLToPath(new URL(`../../../../apps/pwa/src/${path}`, import.meta.url));
const Page = requirePwa(pwaFile('app/space/market/page.tsx')).default;
const { NexusProvider } = requirePwa(pwaFile('nexus/hooks/use-nexus-context.tsx'));
const { createNexusClient } = requirePwa(pwaFile('nexus/client.ts'));
const { DaemonContext } = requirePwa(pwaFile('components/providers/DaemonProvider.tsx'));
const { DaemonClient } = requirePwa(pwaFile('lib/daemon-client.ts'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-FU-EDGE-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3',
  title: 'Legacy plugin list and shipped market screen hide internal jobs without gaps or errors',
  async run(ctx) {
    const baseline = fuScenes.find(scene => scene.id === 'FU-EDGE-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3');
    if (!baseline) return simWorldFailure('FU baseline scene missing', 'The existing FU checks must remain available');
    const baselineResult = await baseline.run(ctx);
    if (!baselineResult.ok) return baselineResult;

    const legacy = join(ctx.universeRoot, 'legacy');
    const keys = generateIndexKeyPair();
    const market = join(legacy, 'markets', 'legacy-market');
    mkdirSync(market, { recursive: true });
    const marketBytes = Buffer.from(JSON.stringify({
      name: 'legacy-market',
      interface: { displayName: 'Legacy' },
      sequence: 1,
      plugins: [...INTERNAL_JOBS, 'ordinary-plugin'].map(name => ({
        name,
        version: name === 'weekly-rnd-rollup' ? '0.1.0' : '1.0.0',
        source: { source: 'local' },
        artifact: { key: 'fixture.tgz', bytes: 1, sha256: 'a'.repeat(64) },
        'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } },
      })),
    }));
    writeFileSync(join(market, 'marketplace.json'), marketBytes);
    writeFileSync(join(market, 'index.sig'), signIndex(marketBytes, keys.privateKeyPem, keys.keyId));
    writeFileSync(join(legacy, 'config.json'), JSON.stringify({ market: { trustedKeys: [{ keyId: keys.keyId, publicKey: keys.publicKey }] } }));

    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    const globals = {
      window,
      document: window.document,
      HTMLElement: window.HTMLElement,
      Node: window.Node,
      Event: window.Event,
      navigator: { language: 'en-US', userAgent: 'Electron' },
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const originals = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

    setElanousConfigDir(legacy);
    resetUserConfig();
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const eventBus = new NexusEventBus();
    state.bus = eventBus;
    const server = startNexusHttpServer({
      state,
      registry: new TabRegistry(state),
      eventBus,
      pluginStateRoot: legacy,
      metaApi: { bearerToken: 'fixture-token', noAuth: false },
      startPort: simkitPorts()[0]!,
      portRange: 1,
    });
    const host = window.document.querySelector('#root')! as HTMLElement;
    const view = createRoot(host);
    try {
      const client = createNexusClient({ baseUrl: server.url, token: 'fixture-token' });
      const daemonClient = new DaemonClient({ baseUrl: server.url, token: 'fixture-token', provider: '' });
      const daemon = {
        client: daemonClient,
        config: { baseUrl: server.url, token: 'fixture-token', provider: '' },
        setConfig: () => {},
        sessionId: '',
        setSessionId: () => {},
      };
      await act(async () => {
        view.render(createElement(DaemonContext.Provider, { value: daemon }, createElement(NexusProvider, { client }, createElement(Page))));
      });
      for (let attempt = 0; attempt < 100 && !host.querySelector('[data-studio="ordinary-plugin"]'); attempt++) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      }
      const rows = [...host.querySelectorAll('[data-studio]')].map(row => row.getAttribute('data-studio'));
      const text = host.textContent ?? '';
      const hasError = !!host.querySelector('[role="alert"]') || /Could not load the market|마켓을 불러오지 못했습니다|마켓 서버에 연결되지 않았습니다|Loading the market/.test(text);
      if (JSON.stringify(rows) !== '["ordinary-plugin"]' || INTERNAL_JOBS.some(name => text.includes(name)) || hasError) {
        return simWorldFailure('legacy shipped market screen showed internal jobs, empty slots, or errors', JSON.stringify({ rows, text, hasError }));
      }
      ctx.recorder.event('promise-kept-fu-edge-plugin-internal-jobs-leave-rest-w3', {
        screenRows: rows,
        internalJobsAbsent: INTERNAL_JOBS.every(name => !text.includes(name)),
        baseline: 'FU-EDGE-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3',
      });
      return { ok: true };
    } finally {
      await act(async () => { view.unmount(); });
      server.stop();
      resetElanousConfigDir();
      resetUserConfig();
      for (const [key, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];

function parseHTML(html: string): { window: Window & typeof globalThis } {
  return requirePwa('linkedom').parseHTML(html);
}
