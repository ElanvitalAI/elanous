import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { evaluateChainStewardReplay } from '../../../domains/chain-steward-eval.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PLUGIN_DIR = join(REPO, 'plugins/market-chain-steward');
const AGENT_SUBPATH = 'graphs/loop-agents/market-chain-steward';
const TRIGGERS_SUBPATH = 'graphs/triggers';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-CHAIN-STEWARD-AGENT',
    title: 'market-chain-steward v3 YAML instance: 3x diverging -> 1 L1 proposal, regime transition -> 1 freeze',
    async run(ctx) {
      const events = [
        { tick: 1, chainId: 'fed-krw-seed', outcome: 'diverging' as const, regime: 'tightening', evidenceRef: `s${ctx.seed}:t1` },
        { tick: 2, chainId: 'fed-krw-seed', outcome: 'diverging' as const, regime: 'tightening', evidenceRef: `s${ctx.seed}:t2` },
        { tick: 3, chainId: 'fed-krw-seed', outcome: 'diverging' as const, regime: 'tightening', evidenceRef: `s${ctx.seed}:t3` },
        { tick: 4, chainId: 'fed-krw-seed', outcome: 'inconclusive' as const, regime: 'pivot-easing', evidenceRef: `s${ctx.seed}:t4` },
      ];
      const out = evaluateChainStewardReplay(PLUGIN_DIR, AGENT_SUBPATH, TRIGGERS_SUBPATH, events);

      ctx.recorder.event('chain.steward.replay', {
        lintOk: out.lintOk,
        codeFileCount: out.pluginCodeFiles.length,
        proposals: out.proposals.length,
        freezes: out.freezes.length,
        ledgerLen: out.ledger.length,
      });

      const ok = out.lintOk
        && out.pluginCodeFiles.length === 0
        && out.proposals.length === 1
        && out.proposals[0]?.cap === 'L1'
        && out.freezes.length === 1
        && out.promotionFrozen
        && out.ledger.length === 2;

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'market-chain-steward replay did not match 1 L1 proposal + 1 freeze with 0 plugin code files',
            diff: JSON.stringify({
              lintOk: out.lintOk,
              lintErrors: out.lintErrors,
              codeFiles: out.pluginCodeFiles,
              proposals: out.proposals.length,
              freezes: out.freezes.length,
            }),
          };
    },
  },
];
