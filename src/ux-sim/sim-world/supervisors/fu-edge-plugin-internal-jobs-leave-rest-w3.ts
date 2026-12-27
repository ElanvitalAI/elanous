// Legacy installation inventory is fixture state; listing goes through the shipped HTTP door.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import { runPluginGapAutoInstall } from '../../../plugins/install/plugin-gap.js';
import { evaluateChainStewardReplay } from '../../../domains/chain-steward-eval.js';
import { liveGraphBody } from '../../../loop-agent/v5/elan-template-run.js';
import type { ElanWorld } from '../../../loop-agent/v5/world.js';
import type { ElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { readArtifactEnvelopes } from '../../../kit/elan-organ/artifact.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { listInstalledPlugins } from '../../../plugins/install/plugin-install.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldScenarios as original } from './plugin-internal-jobs-leave-rest-w3.js';
import { simWorldScenarios as weekly } from './plugin-internal-jobs-leave-rest-w2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3',
  title: 'Legacy installed plugin API hides internal jobs without deleting them',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'legacy');
    const names = ['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup', 'ordinary-plugin'];
    for (const name of names) {
      const version = name === 'weekly-rnd-rollup' ? '0.1.0' : '1.0.0';
      const dir = join(root, 'plugins', 'legacy-market', name, version);
      mkdirSync(dir, { recursive: true });
      if (name === 'ordinary-plugin') {
        writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: name, name, version: '1.0.0', main: './plugin.ts', capabilities: [], contributes: {} }));
      } else {
        cpSync(resolve('plugins', name), dir, { recursive: true });
        if (name === 'plugin-gap')
          writeFileSync(join(dir, 'plugin.json'), JSON.stringify({ id: name, name, version: '1.0.0', main: './plugin.ts', capabilities: [], contributes: {} }));
      }
    }
    const ledger = join(root, 'plugins', 'installed.json');
    writeFileSync(ledger, JSON.stringify(names.map(name => ({ market: 'legacy-market', name, version: name === 'weekly-rnd-rollup' ? '0.1.0' : '1.0.0' }))));
    const before = readFileSync(ledger, 'utf8');
    const inventory = listInstalledPlugins(root).map(item => item.name).sort();
    if (JSON.stringify(inventory) !== '["market-chain-steward","ordinary-plugin","plugin-gap","weekly-rnd-rollup"]')
      return simWorldFailure('legacy installation missing', JSON.stringify(inventory));
    const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
    const eventBus = new NexusEventBus(); state.bus = eventBus;
    const server = startNexusHttpServer({ state, registry: new TabRegistry(state), eventBus, pluginStateRoot: root,
      metaApi: { bearerToken: 'fixture-token', noAuth: false }, startPort: simkitPorts()[0]!, portRange: 1 });
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetch(`${server.url}/v1/plugins`, { headers: { authorization: 'Bearer fixture-token' } });
        if (response.status !== 200) return simWorldFailure('plugin list HTTP error', String(response.status));
        const visible = await response.json() as Array<{ name: string }>;
        if (JSON.stringify(visible.map(item => item.name)) !== '["ordinary-plugin"]')
          return simWorldFailure('legacy plugin list exposes internal jobs or loses ordinary plugin', JSON.stringify(visible.map(item => item.name)));
      }
      if (readFileSync(ledger, 'utf8') !== before)
        return simWorldFailure('legacy inventory changed', 'Listing must not delete installed jobs');
    } finally { server.stop(); }
    // Run the jobs after the real list entry against the same old state root.
    const installs: string[] = [];
    const gap = await runPluginGapAutoInstall({
      runId: `legacy-gap-${ctx.seed}-${ctx.engine}`, stateRoot: root,
      event: { kind: 'capability-missing', capability: 'market-data', originalNodeId: 'answer' },
      catalog: [{ id: 'marketplace-market-data', name: 'Market Data', source: 'market', market: 'elanous-official', version: '1.0.0', description: 'Market data', keywords: ['market-data'], capabilities: [{ name: 'market-data' }], requiredCredentials: ['market-data-key'] }],
      readyCredentials: ['market-data-key'], install: candidate => { installs.push(candidate.id); }, rollback: () => {},
      replayOriginalNode: () => ({ ok: true, answer: 'KOSPI 2650', sources: ['https://market-data.example/kospi'] }),
    });
    if (gap.terminal !== 'done' || installs.join(',') !== 'marketplace-market-data' || gap.replay?.answer !== 'KOSPI 2650' || gap.replay.sources?.join(',') !== 'https://market-data.example/kospi')
      return simWorldFailure('legacy plugin-gap failed', JSON.stringify({ gap, installs }));
    const steward = evaluateChainStewardReplay(join(root, 'plugins/legacy-market/market-chain-steward/1.0.0'), 'graphs/loop-agents/market-chain-steward', 'graphs/triggers', [
      { tick: 1, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'one' },
      { tick: 2, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'two' },
      { tick: 3, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'three' },
      { tick: 4, chainId: 'test', outcome: 'inconclusive', regime: 'easing', evidenceRef: 'four' },
    ]);
    if (!steward.lintOk || steward.agentId !== 'market-chain-steward' || steward.proposals.length !== 1 || steward.proposals[0]?.cap !== 'L1' || steward.freezes.length !== 1 || !steward.promotionFrozen)
      return simWorldFailure('legacy market-chain-steward failed', JSON.stringify(steward));
    const source = join(root, 'project/context/rnd');
    mkdirSync(source, { recursive: true });
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['과제ID', '과제명', '상태', '예산(백만원)', '집행(백만원)'], ['PA-1', 'Example', '지연', 10, 4],
    ]), '과제');
    XLSX.writeFile(book, join(source, 'physical-ai-rnd-tasks.xlsx'));
    const body = liveGraphBody(root, join(root, 'project'), 'weekly-rnd-rollup', { role: 'physical-ai', upstream: [] }, 'weekly-rnd-rollup');
    const result = await body({ elan: 'legacy-sim', unit: 'example', ask: 'Collect the weekly tasks', graph: 'plugin:weekly-rnd-package',
      world: { name: 'sim', organs: [], locations: {}, secrets: [] } as unknown as ElanWorld,
      workdir: { runDir: join(root, 'run') } as ElanWorkdirContract, attempt: 1 });
    if (!result.ok || JSON.stringify(result.path) !== '["compute","render-pdf","ko-book","verify","done"]')
      return simWorldFailure('legacy weekly R&D failed', JSON.stringify(result));
    const artifacts = readArtifactEnvelopes(join(root, 'run/bodies/package-1/artifacts'));
    const part = artifacts.envelopes.find(e => e.id === 'rnd.division.physical-ai');
    if (!part || part.facts.task_count !== 1 || part.facts.delayed_count !== 1 || part.facts.budget_total !== 10 || part.facts.spent_total !== 4)
      return simWorldFailure('legacy weekly R&D artifact changed', JSON.stringify(artifacts));
    if (readFileSync(ledger, 'utf8') !== before)
      return simWorldFailure('legacy inventory changed after jobs', 'Jobs must not remove the existing installation');
    const old = original.find(scene => scene.id === 'PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3');
    const weeklyJob = weekly.find(scene => scene.id === 'PLUGIN-INTERNAL-JOBS-LEAVE-REST-W2');
    if (!old || !weeklyJob) return simWorldFailure('job scene missing', 'Original regression scenes must remain available');
    const oldResult = await old.run(ctx);
    if (!oldResult.ok) return oldResult;
    const weeklyResult = await weeklyJob.run(ctx);
    if (!weeklyResult.ok) return weeklyResult;
    ctx.recorder.event('legacy-plugin-list', { inventory, visible: 'ordinary-plugin', original: 'pass', weekly: 'pass' });
    return { ok: true };
  },
}];
