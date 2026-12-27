import { join, resolve } from 'node:path';
import { runPluginGapAutoInstall } from '../../../plugins/install/plugin-gap.js';
import { evaluateChainStewardReplay } from '../../../domains/chain-steward-eval.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3',
  title: 'Reject empty plugin capability and preserve installation',
  async run(ctx) {
    const installed: string[] = [];
    const common = {
      stateRoot: join(ctx.universeRoot, 'plugin-gap'),
      catalog: [{ id: 'marketplace-market-data', name: 'Market Data', source: 'market' as const, market: 'elanous-official', version: '1.0.0', description: 'Market data', keywords: ['market-data'], capabilities: [{ name: 'market-data' }], requiredCredentials: ['market-data-key'] }],
      readyCredentials: ['market-data-key'],
      install: (candidate: { id: string }) => { installed.push(candidate.id); },
      rollback: () => {},
      replayOriginalNode: () => ({ ok: true, answer: 'KOSPI 2650', sources: ['https://market-data.example/kospi'] }),
    };
    const invalid = await runPluginGapAutoInstall({ ...common, runId: `invalid-${ctx.seed}-${ctx.engine}`, event: { kind: 'capability-missing', capability: '  ', originalNodeId: 'answer' } });
    if (invalid.terminal !== 'failed' || invalid.duplicateSkipped || invalid.error !== 'capability is empty' || installed.length !== 0) {
      return simWorldFailure(`empty capability terminal=${invalid.terminal} duplicate=${invalid.duplicateSkipped} error=${invalid.error}`, 'empty capability must fail, not appear duplicate');
    }
    const valid = await runPluginGapAutoInstall({ ...common, runId: `valid-${ctx.seed}-${ctx.engine}`, event: { kind: 'capability-missing', capability: 'market-data', originalNodeId: 'answer' } });
    if (valid.terminal !== 'done' || installed.join(',') !== 'marketplace-market-data' || valid.replay?.sources?.join(',') !== 'https://market-data.example/kospi') {
      return simWorldFailure(`valid terminal=${valid.terminal} installed=${installed.join(',')}`, 'existing plugin installation changed');
    }
    const steward = evaluateChainStewardReplay(join(repo, 'plugins/market-chain-steward'), 'graphs/loop-agents/market-chain-steward', 'graphs/triggers', [
      { tick: 1, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'one' },
      { tick: 2, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'two' },
      { tick: 3, chainId: 'test', outcome: 'diverging', regime: 'tightening', evidenceRef: 'three' },
      { tick: 4, chainId: 'test', outcome: 'inconclusive', regime: 'easing', evidenceRef: 'four' },
    ]);
    if (!steward.lintOk || steward.proposals.length !== 1 || steward.proposals[0]?.cap !== 'L1' || steward.freezes.length !== 1 || !steward.promotionFrozen) {
      return simWorldFailure(`steward proposals=${steward.proposals.length} freezes=${steward.freezes.length}`, 'existing steward behavior changed');
    }
    return { ok: true };
  },
}];
