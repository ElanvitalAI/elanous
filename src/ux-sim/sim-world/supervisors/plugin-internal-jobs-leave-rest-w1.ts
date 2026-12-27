// PLUGIN-INTERNAL-JOBS-LEAVE-REST-W1 — plugin-gap and market-chain-steward behaviors remain in graphs after installation.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  PLUGIN_GAP_GRAPH_PATH,
  runPluginGapAutoInstall,
  type PluginGapCatalogEntry,
} from '../../../plugins/install/plugin-gap.js';
import { evaluateChainStewardReplay, type ChainStewardReplayEvent } from '../../../domains/chain-steward-eval.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const MARKET_PLUGIN = join(REPO, 'plugins/market-chain-steward');
const MARKET_AGENT = join(MARKET_PLUGIN, 'graphs/loop-agents/market-chain-steward/agent.yaml');
const MARKET_TRIGGER = join(MARKET_PLUGIN, 'graphs/triggers/market-chain-steward-agent.yaml');

const CATALOG: readonly PluginGapCatalogEntry[] = [{
  id: 'marketplace-market-data',
  name: 'Marketplace Market Data',
  source: 'market',
  market: 'elanous-official',
  version: '1.0.0',
  description: 'Market data with cited sources.',
  keywords: ['market-data'],
  capabilities: [{ name: 'market-data' }],
  requiredCredentials: ['market-data-key'],
}];

const EVENTS: readonly ChainStewardReplayEvent[] = [
  { tick: 1, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t1-div' },
  { tick: 2, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t2-div' },
  { tick: 3, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t3-div' },
  { tick: 4, chainId: 'fed-krw-seed', outcome: 'inconclusive', regime: 'pivot-easing', evidenceRef: 'ev:t4-regime-shift' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PLUGIN-INTERNAL-JOBS-LEAVE-REST-W1',
    title: 'plugin-gap and market-chain-steward behaviors remain in graphs after installation',
    async run(ctx) {
      const installed: string[] = [];
      const replaySources = ['https://market-data.example/kospi'];
      const pluginRun = await runPluginGapAutoInstall({
        runId: `plugin-internal-jobs-leave-rest-w1-${ctx.seed}-${ctx.engine}`,
        stateRoot: join(ctx.universeRoot, 'plugin-gap-state'),
        event: { kind: 'capability-missing', capability: 'market-data', originalNodeId: 'answer-investment-question' },
        catalog: CATALOG,
        readyCredentials: ['market-data-key'],
        install: candidate => { installed.push(candidate.id); },
        rollback: () => {},
        replayOriginalNode: () => ({ ok: true, answer: 'KOSPI 2650', sources: replaySources }),
      });
      const chainRun = evaluateChainStewardReplay(MARKET_PLUGIN, 'graphs/loop-agents/market-chain-steward', 'graphs/triggers', EVENTS);
      const graphFiles = {
        pluginGap: existsSync(PLUGIN_GAP_GRAPH_PATH),
        marketAgent: existsSync(MARKET_AGENT),
        marketTrigger: existsSync(MARKET_TRIGGER),
      };
      ctx.recorder.event('plugin-internal-jobs-leave-rest-w1', {
        pluginPath: pluginRun.path,
        installed,
        replaySources: pluginRun.replay?.sources ?? [],
        graphFiles,
        chainAgentId: chainRun.agentId,
        proposals: chainRun.proposals.length,
        freezes: chainRun.freezes.length,
        ledgerRows: chainRun.ledger.length,
      });

      // C1: each graph-backed behavior is checked independently with literal expectations.
      if (pluginRun.terminal !== 'done') return simWorldFailure(`plugin-gap terminal=${pluginRun.terminal}`, 'plugin-gap did not complete');
      if (pluginRun.path.join('>') !== 'lock-capability>search-candidates>trust-gate>credential-check>install-plugin>replay-node>notify-ceo>done') {
        return simWorldFailure(`plugin-gap path=${pluginRun.path.join('>')}`, 'plugin-gap graph path changed');
      }
      if (installed.join(',') !== 'marketplace-market-data' || pluginRun.replay?.sources?.join(',') !== replaySources.join(',')) {
        return simWorldFailure(`plugin-gap install=${installed.join(',')} sources=${pluginRun.replay?.sources?.join(',') ?? ''}`, 'plugin-gap evidence changed');
      }
      if (chainRun.agentId !== 'market-chain-steward' || !chainRun.lintOk || chainRun.pluginCodeFiles.length !== 0) {
        return simWorldFailure(`market-chain-steward lint=${chainRun.lintOk} code=${chainRun.pluginCodeFiles.join(',')}`, 'market-chain-steward graph is not declarative');
      }
      if (chainRun.proposals.length !== 1 || chainRun.proposals[0]?.kind !== 'l1_remeasure_proposal' || chainRun.proposals[0]?.divergingStreak !== 3) {
        return simWorldFailure(`market-chain-steward proposals=${chainRun.proposals.length}`, 'market-chain-steward proposal behavior changed');
      }
      if (chainRun.freezes.length !== 1 || chainRun.freezes[0]?.kind !== 'promotion_freeze' || !chainRun.promotionFrozen) {
        return simWorldFailure(`market-chain-steward freezes=${chainRun.freezes.length}`, 'market-chain-steward freeze behavior changed');
      }

      // E1: the already-delivered graph files remain present and wired together.
      if (!graphFiles.pluginGap || !graphFiles.marketAgent || !graphFiles.marketTrigger) {
        return simWorldFailure(`graph-files=${JSON.stringify(graphFiles)}`, 'installed graph files are missing');
      }
      return { ok: true };
    },
  },
];
