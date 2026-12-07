import { classifyLanes, loadLanePolicy, type LaneInput } from '../../../kit/lane-triage/index.js';
import { BUILTIN_JEV_SITES_FILE, fileJevBreaker, readJevSites } from '../../../kit/jev-decide/index.js';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANE-CLASSIFIER-JEV-FALLBACK',
  title: 'Lane classification survives Jev outages',
  async run(ctx) {
    const policy = loadLanePolicy();
    if (!policy) return { ok: false, diff: 'Missing lane policy' };
    const table = readJevSites([BUILTIN_JEV_SITES_FILE]);
    const site = table.sites['lane-triage']!;
    const cards = new Map<string, LaneInput>([
      ['grey', { kind: 'review', paths: ['src/work.ts'], hotPathCount: 1, ownDeltaChars: 600, reviewDeltaCap: 1000 }],
      ['retry', { kind: 'review', paths: ['src/work.ts'], review: { round: 2, state: 'fail', lastFailWhy: 'review gave no verdict (no-verdict-line)' } }],
      ['split', { kind: 'cell', paths: ['package.json'], carries: 3 }],
      ['docs', { kind: 'cell', paths: ['docs/guide.md'] }],
    ]);
    let calls = 0;
    let questions = 0;
    const run = async (name: string, mode: 'credit' | 'timeout') => classifyLanes(cards, policy, {
      table: { ...table, sites: { 'lane-triage': { ...site, timeoutMs: 15 } } },
      breaker: fileJevBreaker(join(ctx.universeRoot, `lane-${name}.json`)),
      log: () => {},
      postCard: () => null,
      transport: request => {
        calls++;
        questions = Object.keys(request.questions).length;
        if (mode === 'credit') throw new Error('Jev HTTP 402');
        return new Promise(() => {});
      },
    });
    const credit = await run('credit', 'credit');
    const breaker = await run('credit', 'credit');
    const timeout = await run('timeout', 'timeout');
    // Conservative lane per border (LANE-TRIAGE §3.3): grey/retry fall back to standard · a heavy item asked the split
    // question stays heavy — an outage never demotes a hub or security item.
    const expected: Record<string, string> = { grey: 'standard', retry: 'standard', split: 'heavy' };
    const ok = [credit, breaker, timeout].every(result => Object.entries(expected).every(([id, lane]) =>
      result.get(id)?.lane === lane && result.get(id)?.by === 'fallback') && result.get('docs')?.lane === 'express')
      && credit.get('grey')?.why === 'credit-exhausted' && breaker.get('grey')?.why === 'breaker-open'
      && timeout.get('grey')?.why === 'timeout' && calls === 2 && questions === 3;
    return ok ? { ok: true } : { ok: false, reason: 'Jev fallback or batching mismatch', diff: JSON.stringify({ credit: [...credit], breaker: [...breaker], timeout: [...timeout], calls, questions }) };
  },
}, {
  id: 'LANE-CLASSIFIER-JEV-ANSWERS',
  title: 'Confident Jev answers move border cards to their lanes',
  async run() {
    const policy = loadLanePolicy();
    if (!policy) return { ok: false, diff: 'Missing lane policy' };
    const table = readJevSites([BUILTIN_JEV_SITES_FILE]);
    const cards = new Map<string, LaneInput>([
      ['grey', { kind: 'review', paths: ['src/work.ts'], hotPathCount: 1, ownDeltaChars: 600, reviewDeltaCap: 1000 }],
      ['retry', { kind: 'review', paths: ['src/work.ts'], review: { round: 2, state: 'fail', lastFailWhy: 'review gave no verdict (no-verdict-line)' } }],
      ['split', { kind: 'cell', paths: ['package.json'], carries: 3 }],
      ['structural', { kind: 'review', paths: ['src/work.ts'], review: { round: 2, state: 'fail', lastFailWhy: 'core finding: workspace not returned' } }],
    ]);
    // The outside world (the Jev endpoint) answers per question type; the classifier maps the answers.
    const answer = (transientP: number) => classifyLanes(cards, policy, {
      table, log: () => {}, postCard: () => null,
      transport: async request => ({ model: 'sim', answers: Object.fromEntries(Object.entries(request.questions).map(([key, q]) => [key,
        q.type === 'choice' ? { type: 'choice' as const, probabilities: { heavy: 0.95, standard: 0.05 } }
          : q.type === 'noul' ? { type: 'noul' as const, noul: transientP }
            : { type: 'score' as const, score: 4, confidence: 0.92 }])) }),
    });
    const structural = await answer(0.05);
    const transient = await answer(0.95);
    const got = (m: Map<string, { lane: string; by: string; splitSignal?: string }>, id: string) => m.get(id);
    const ok = got(structural, 'grey')?.lane === 'heavy' && got(structural, 'grey')?.by === 'jev'
      && got(structural, 'retry')?.lane === 'blocked' && got(structural, 'retry')?.by === 'jev'
      && got(transient, 'retry')?.lane === 'standard' && got(transient, 'retry')?.by === 'jev'
      && got(structural, 'split')?.lane === 'heavy' && got(structural, 'split')?.splitSignal === 'lane-heavy'
      && got(structural, 'structural')?.lane === 'blocked' && got(structural, 'structural')?.by === 'rule';
    return ok ? { ok: true } : { ok: false, reason: 'Jev answer mapping mismatch', diff: JSON.stringify({ structural: [...structural], transient: [...transient] }) };
  },
}];
