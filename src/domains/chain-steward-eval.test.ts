import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { evaluateChainStewardReplay, type ChainStewardReplayEvent } from './chain-steward-eval.js';

const REPO = resolve(import.meta.dir, '../..');
const PLUGIN_DIR = join(REPO, 'plugins/market-chain-steward');
const AGENT_SUBPATH = 'graphs/loop-agents/market-chain-steward';
const TRIGGERS_SUBPATH = 'graphs/triggers';

describe('MKT-CHAIN-STEWARD-AGENT — agent.yaml v3 instance (0 agent TS), diverging 3x -> L1 proposal 1, regime shift -> freeze 1', () => {
  test('lints agent.yaml v3 cleanly with 0 code files in plugin bundle and emits 1 L1 proposal + 1 promotion freeze on replay', () => {
    const events: ChainStewardReplayEvent[] = [
      { tick: 1, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t1-div' },
      { tick: 2, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t2-div' },
      { tick: 3, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t3-div' },
      { tick: 4, chainId: 'fed-krw-seed', outcome: 'inconclusive', regime: 'pivot-easing', evidenceRef: 'ev:t4-regime-shift' },
    ];

    const run1 = evaluateChainStewardReplay(PLUGIN_DIR, AGENT_SUBPATH, TRIGGERS_SUBPATH, events);
    const run2 = evaluateChainStewardReplay(PLUGIN_DIR, AGENT_SUBPATH, TRIGGERS_SUBPATH, events);

    expect(run1.canonicalHash).toBe(run2.canonicalHash);
    expect(run1.lintOk).toBe(true);
    expect(run1.lintErrors).toEqual([]);
    expect(run1.lintWarnings).toEqual([]);
    expect(run1.agentId).toBe('market-chain-steward');
    expect(run1.pluginCodeFiles).toEqual([]);

    expect(run1.proposals.length).toBe(1);
    expect(run1.proposals[0]!.cap).toBe('L1');
    expect(run1.proposals[0]!.divergingStreak).toBe(3);
    expect(run1.proposals[0]!.tick).toBe(3);

    expect(run1.freezes.length).toBe(1);
    expect(run1.freezes[0]!.fromRegime).toBe('tightening');
    expect(run1.freezes[0]!.toRegime).toBe('pivot-easing');
    expect(run1.promotionFrozen).toBe(true);

    expect(run1.ledger.map((row) => row.action)).toEqual([
      'l1_remeasure_proposal',
      'promotion_freeze',
    ]);
  });

  test('does not emit L1 proposal when diverging streak resets before threshold', () => {
    const events: ChainStewardReplayEvent[] = [
      { tick: 1, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t1' },
      { tick: 2, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t2' },
      { tick: 3, chainId: 'fed-krw-seed', outcome: 'confirming', regime: 'tightening', evidenceRef: 'ev:t3' },
      { tick: 4, chainId: 'fed-krw-seed', outcome: 'diverging', regime: 'tightening', evidenceRef: 'ev:t4' },
    ];

    const out = evaluateChainStewardReplay(PLUGIN_DIR, AGENT_SUBPATH, TRIGGERS_SUBPATH, events);
    expect(out.lintOk).toBe(true);
    expect(out.proposals.length).toBe(0);
    expect(out.freezes.length).toBe(0);
    expect(out.promotionFrozen).toBe(false);
    expect(out.ledger.length).toBe(0);
  });
});
