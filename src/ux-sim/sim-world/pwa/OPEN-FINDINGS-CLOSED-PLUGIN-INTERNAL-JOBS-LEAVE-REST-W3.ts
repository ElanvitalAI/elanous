import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';
import * as XLSX from 'xlsx';
import { evaluateChainStewardReplay } from '../../../domains/chain-steward-eval.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { readArtifactEnvelopes } from '../../../kit/elan-organ/artifact.js';
import type { ElanWorld } from '../../../loop-agent/v5/world.js';
import { liveGraphBody } from '../../../loop-agent/v5/elan-template-run.js';
import { generateIndexKeyPair, signIndex } from '../../../market/signed-index.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { runPluginGapAutoInstall } from '../../../plugins/install/plugin-gap.js';
import { resetUserConfig } from '../../../user-config.js';
import type { ElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const INTERNAL_JOBS = ['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup'] as const;
const ALL_PLUGINS = [...INTERNAL_JOBS, 'ordinary-plugin'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3',
  title: 'Legacy install hides internal jobs in CLI, HTTP, and PWA market without gaps or errors while jobs continue',
  async run(ctx) {
    const legacy = join(ctx.universeRoot, `legacy-${ctx.seed}`);
    for (const name of ALL_PLUGINS) {
      const version = name === 'weekly-rnd-rollup' ? '0.1.0' : '1.0.0';
      const dir = join(legacy, 'plugins', 'legacy-market', name, version);
      mkdirSync(dir, { recursive: true });
      if (name === 'ordinary-plugin' || name === 'plugin-gap') {
        writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: name, name, version, main: './plugin.ts', capabilities: [], contributes: {} }));
      } else {
        cpSync(resolve(REPO, 'plugins', name), dir, { recursive: true });
      }
    }
    const ledger = join(legacy, 'plugins', 'installed.json');
    writeFileSync(ledger, JSON.stringify(ALL_PLUGINS.map(name => ({
      market: 'legacy-market',
      name,
      version: name === 'weekly-rnd-rollup' ? '0.1.0' : '1.0.0',
    }))));
    const ledgerBefore = readFileSync(ledger, 'utf8');

    const cli = (root: string, json: boolean) => spawnElanousSync(
      [`--test=${root}`, 'plugin', 'list', ...(json ? ['--json'] : [])],
      { cwd: REPO, stateDir: root, encoding: 'utf8', env: { ...process.env, ELANOUS_CONFIG_DIR: root }, timeout: 60_000 },
    ) as import('node:child_process').SpawnSyncReturns<string>;

    const oldJson = cli(legacy, true);
    if (oldJson.status !== 0 || oldJson.error || /plugin list failed/i.test(oldJson.stderr)) {
      return simWorldFailure('legacy plugin list CLI failed', JSON.stringify({ status: oldJson.status, stderr: oldJson.stderr }));
    }
    let cliNames: unknown;
    try { cliNames = (JSON.parse(oldJson.stdout) as Array<{ name: string }>).map(item => item.name); }
    catch { return simWorldFailure('legacy plugin list CLI returned invalid JSON', oldJson.stdout); }
    if (JSON.stringify(cliNames) !== '["ordinary-plugin"]') {
      return simWorldFailure('legacy plugin list CLI exposes internal jobs or drops ordinary plugin', JSON.stringify(cliNames));
    }

    const oldText = cli(legacy, false);
    if (oldText.status !== 0 || oldText.error || oldText.stdout.trim() !== 'ordinary-plugin@1.0.0 (legacy-market)') {
      return simWorldFailure('legacy plugin list text output incorrect', JSON.stringify({ status: oldText.status, stdout: oldText.stdout, stderr: oldText.stderr }));
    }
    if (readFileSync(ledger, 'utf8') !== ledgerBefore) {
      return simWorldFailure('legacy ledger mutated by plugin list', 'Listing must not remove internal jobs from installed.json');
    }

    const fresh = join(ctx.universeRoot, `fresh-${ctx.seed}`);
    mkdirSync(fresh, { recursive: true });
    const freshJson = cli(fresh, true);
    if (freshJson.status !== 0 || freshJson.error || freshJson.stdout.trim() !== '[]') {
      return simWorldFailure('fresh plugin list CLI incorrect', JSON.stringify({ status: freshJson.status, stdout: freshJson.stdout, stderr: freshJson.stderr }));
    }

    // Signed legacy market on disk (external persisted state) so both HTTP index and PWA screen load real data.
    const keys = generateIndexKeyPair();
    for (const root of [fresh, legacy]) {
      const market = join(root, 'markets', 'legacy-market');
      mkdirSync(market, { recursive: true });
      const bytes = Buffer.from(JSON.stringify({
        name: 'legacy-market',
        interface: { displayName: 'Legacy' },
        sequence: 1,
        plugins: ALL_PLUGINS.map(name => ({
          name,
          version: name === 'weekly-rnd-rollup' ? '0.1.0' : '1.0.0',
          source: { source: 'local' },
          artifact: { key: 'fixture.tgz', bytes: 1, sha256: 'a'.repeat(64) },
          'ai.elanous': { capabilities: [], connectors: [], pricing: { model: 'free' } },
        })),
      }));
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
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }

    try {
      for (const [label, install] of [['fresh', fresh], ['old', legacy]] as const) {
        setElanousConfigDir(install);
        resetUserConfig();
        const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
        const eventBus = new NexusEventBus();
        state.bus = eventBus;
        const startPort = process.env.ELANOUS_SIMKIT_PORT_BASE
          ? simkitPorts()[0]!
          : 43_000 + ctx.seed * 100 + (label === 'old' ? 10 : 0);
        const server = startNexusHttpServer({
          state,
          registry: new TabRegistry(state),
          eventBus,
          pluginStateRoot: install,
          metaApi: { bearerToken: 'fixture-token', noAuth: false },
          startPort,
          portRange: 10,
        });
        const host = window.document.querySelector('#root')! as HTMLElement;
        const view = createRoot(host);
        try {
          const pluginsResp = await fetch(`${server.url}/v1/plugins`, { headers: { authorization: 'Bearer fixture-token' } });
          if (pluginsResp.status !== 200) {
            return simWorldFailure(`${label} /v1/plugins HTTP error`, String(pluginsResp.status));
          }
          const httpPlugins = (await pluginsResp.json()) as Array<{ name: string }>;
          const expectedHttp = label === 'old' ? ['ordinary-plugin'] : [];
          if (JSON.stringify(httpPlugins.map(item => item.name)) !== JSON.stringify(expectedHttp)) {
            return simWorldFailure(`${label} /v1/plugins exposed internal jobs or missed ordinary plugin`, JSON.stringify(httpPlugins));
          }

          const indexResp = await fetch(`${server.url}/v1/plugins/index`, { headers: { authorization: 'Bearer fixture-token' } });
          if (indexResp.status !== 200) {
            return simWorldFailure(`${label} /v1/plugins/index HTTP error`, String(indexResp.status));
          }
          const indexBody = (await indexResp.json()) as { markets: Array<{ plugins: Array<{ name: string }> }> };
          const offered = indexBody.markets.flatMap(m => m.plugins.map(p => p.name));
          if (JSON.stringify(offered) !== '["ordinary-plugin"]') {
            return simWorldFailure(`${label} /v1/plugins/index exposed internal jobs`, JSON.stringify(offered));
          }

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
          if (
            JSON.stringify(rows) !== '["ordinary-plugin"]' ||
            INTERNAL_JOBS.some(name => text.includes(name)) ||
            host.querySelector('[role="alert"]') ||
            /Could not load the market|마켓을 불러오지 못했습니다|마켓 서버에 연결되지 않았습니다|Loading the market/.test(text)
          ) {
            return simWorldFailure(`${label} PWA market screen showed internal jobs, empty slots, or errors`, JSON.stringify({ rows, text }));
          }
        } finally {
          await act(async () => { view.unmount(); });
          server.stop();
        }
      }
    } finally {
      resetElanousConfigDir();
      resetUserConfig();
      for (const [key, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }

    if (readFileSync(ledger, 'utf8') !== ledgerBefore) {
      return simWorldFailure('legacy ledger mutated after HTTP/PWA listing', 'Listing must leave installed.json intact');
    }

    // Verify all 3 internal jobs continue working on the same legacy state root.
    const installedViaGap: string[] = [];
    const gapCommon = {
      stateRoot: legacy,
      catalog: [{
        id: 'marketplace-market-data',
        name: 'Market Data',
        source: 'market' as const,
        market: 'elanous-official',
        version: '1.0.0',
        description: 'Market data',
        keywords: ['market-data'],
        capabilities: [{ name: 'market-data' }],
        requiredCredentials: ['market-data-key'],
      }],
      readyCredentials: ['market-data-key'],
      install: (candidate: { id: string }) => { installedViaGap.push(candidate.id); },
      rollback: () => {},
      replayOriginalNode: () => ({ ok: true, answer: 'KOSPI 2650', sources: ['https://market-data.example/kospi'] }),
    };

    const emptyGap = await runPluginGapAutoInstall({
      ...gapCommon,
      runId: `empty-gap-${ctx.seed}-${ctx.engine}`,
      event: { kind: 'capability-missing', capability: '   ', originalNodeId: 'answer' },
    });
    if (emptyGap.terminal !== 'failed' || emptyGap.duplicateSkipped || emptyGap.error !== 'capability is empty' || installedViaGap.length !== 0) {
      return simWorldFailure('plugin-gap did not refuse empty capability', JSON.stringify(emptyGap));
    }

    const validGap = await runPluginGapAutoInstall({
      ...gapCommon,
      runId: `valid-gap-${ctx.seed}-${ctx.engine}`,
      event: { kind: 'capability-missing', capability: 'market-data', originalNodeId: 'answer' },
    });
    if (validGap.terminal !== 'done' || installedViaGap.join(',') !== 'marketplace-market-data' || validGap.replay?.sources?.join(',') !== 'https://market-data.example/kospi') {
      return simWorldFailure('legacy plugin-gap failed', JSON.stringify({ validGap, installedViaGap }));
    }

    const steward = evaluateChainStewardReplay(
      join(legacy, 'plugins/legacy-market/market-chain-steward/1.0.0'),
      'graphs/loop-agents/market-chain-steward',
      'graphs/triggers',
      [
        { tick: 1, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'one' },
        { tick: 2, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'two' },
        { tick: 3, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'three' },
        { tick: 4, chainId: 'test', outcome: 'inconclusive', regime: 'easing', evidenceRef: 'four' },
      ],
    );
    if (!steward.lintOk || steward.agentId !== 'market-chain-steward' || steward.proposals.length !== 1 || steward.proposals[0]?.cap !== 'L1' || steward.freezes.length !== 1 || !steward.promotionFrozen) {
      return simWorldFailure('legacy market-chain-steward failed', JSON.stringify(steward));
    }

    const source = join(legacy, 'project/context/rnd');
    mkdirSync(source, { recursive: true });
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['과제ID', '과제명', '상태', '예산(백만원)', '집행(백만원)'],
      ['PA-1', 'Example', '지연', 10, 4],
    ]), '과제');
    XLSX.writeFile(book, join(source, 'physical-ai-rnd-tasks.xlsx'));
    const body = liveGraphBody(legacy, join(legacy, 'project'), 'weekly-rnd-rollup', { role: 'physical-ai', upstream: [] }, 'weekly-rnd-rollup');
    const rollupResult = await body({
      elan: 'legacy-sim',
      unit: 'example',
      ask: 'Collect the weekly tasks',
      graph: 'plugin:weekly-rnd-package',
      world: { name: 'sim', organs: [], locations: {}, secrets: [] } as unknown as ElanWorld,
      workdir: { runDir: join(legacy, 'run') } as ElanWorkdirContract,
      attempt: 1,
    });
    if (!rollupResult.ok || JSON.stringify(rollupResult.path) !== '["compute","render-pdf","ko-book","verify","done"]') {
      return simWorldFailure('legacy weekly-rnd-rollup failed', JSON.stringify(rollupResult));
    }
    const envelopes = readArtifactEnvelopes(join(legacy, 'run/bodies/package-1/artifacts')).envelopes;
    const part = envelopes.find(env => env.id === 'rnd.division.physical-ai');
    if (!part || part.facts.task_count !== 1 || part.facts.delayed_count !== 1 || part.facts.budget_total !== 10 || part.facts.spent_total !== 4) {
      return simWorldFailure('legacy weekly-rnd-rollup artifact changed', JSON.stringify(envelopes));
    }

    // E1: Damaged ledger input is refused with its reason and changes nothing.
    const damaged = join(ctx.universeRoot, `damaged-${ctx.seed}`);
    mkdirSync(join(damaged, 'plugins'), { recursive: true });
    const damagedLedger = join(damaged, 'plugins', 'installed.json');
    writeFileSync(damagedLedger, '{broken-json');
    const damagedResult = cli(damaged, true);
    if (damagedResult.status === 0 || !/invalid plugin ledger/.test(damagedResult.stderr)) {
      return simWorldFailure('damaged ledger was not refused with reason', JSON.stringify({ status: damagedResult.status, stderr: damagedResult.stderr }));
    }
    if (readFileSync(damagedLedger, 'utf8') !== '{broken-json') {
      return simWorldFailure('damaged ledger was modified on refusal', readFileSync(damagedLedger, 'utf8'));
    }

    ctx.recorder.event('open-findings-closed-plugin-internal-jobs-leave-rest-w3', {
      seed: ctx.seed,
      cliNames,
      rollupPath: rollupResult.path,
    });
    return { ok: true };
  },
}];
