import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewer, loadReviewMixPolicy, reviewFailureStreaks, type Reviewer } from '../../../kit/review-mix/index.js';
import { grokPlacementBlock } from '../../../kit/review-mix/live.js';
import { loadReviewPlacementPolicy, placeSelfReview, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-SUPPLY-ALL-BLOCKED-NO-FALLBACK',
  title: 'All reviewer tiers blocked returns an actionable refusal',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'review-supply');
    mkdirSync(root, { recursive: true });
    const now = Date.parse('2026-12-11T21:55:00Z');
    const ledger = join(root, 'failures.json');
    writeFileSync(ledger, JSON.stringify(['terra', 'claude-acp', 'gemini-acp'].flatMap(reviewer =>
      [1, 2, 3].map(n => ({ reviewer, at: now - n * 60000, failed: true, overload: false, reason: 'synthetic failure' })))));
    const blocks = reviewFailureStreaks(JSON.parse(readFileSync(ledger, 'utf8')), { runs: 3, blockMin: 60 }, now);
    const quota = grokPlacementBlock({ grokCapPercent: 70 }, {
      cached: () => 'usable', rows: () => [{ provider: 'grok', usedPercent: 82, status: 'ok' }], accountCapPercent: () => 100,
    });
    const decision = decideReviewer({ pr: 45340, policy: { ...loadReviewMixPolicy(), mix: { terra: 40, 'claude-acp': 30, 'gemini-acp': 30 }, whenBlocked: ['grok'] }, signals: null });
    let failure = ''; let calls = 0;
    const deps: PlacementRunDeps = {
      hosts: () => ({ localCap: 0, hosts: [
        { host: 'msb1', cap: 8, load1: 1, ncpu: 8 }, { host: 'aws2', cap: 8, load1: 1, ncpu: 8 },
        { host: 'minih', cap: 8, load1: 1, ncpu: 8 }, { host: 'spot', cap: null, load1: 1, ncpu: 8 },
      ] }),
      reviewerBlocked: (r: Reviewer) => blocks[r] ?? (r === 'grok' ? quota : null),
      ssh: () => { calls++; return { rc: 0 }; }, localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null,
      seedOutbox: () => null, mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'scene',
      sleep: () => {}, now: () => now, log: () => {}, fail: why => { failure = why; },
    };
    const rc = await placeSelfReview({ localHost: 'mshq', reviewArgv: ['45340'], prArgs: ['45340'], env: { NODE_ENV: 'test' },
      policy: loadReviewPlacementPolicy(), brain: { reviewer: decision.order[0]!, decision } }, deps);
    const checks = [rc === 75, calls === 0, quota === 'grok usage at/over the review cap or unmeasured',
      ...['terra', 'claude-acp', 'gemini-acp'].map(r => failure.includes(`${r} blocked:`)),
      failure.includes('grok blocked: grok usage at/over the review cap or unmeasured'),
      failure.includes('mshq: review cap 0'), failure.includes('spot: review cap unknown'),
      Object.keys(reviewFailureStreaks([], { runs: 3, blockMin: 60 }, now)).length === 0,
      Object.keys(reviewFailureStreaks(JSON.parse(readFileSync(ledger, 'utf8')), { runs: 3, blockMin: 60 }, now + 61 * 60000)).length === 0];
    ctx.recorder.event('review-supply', { rc, failure, calls });
    const failed = checks.flatMap((ok, i) => ok ? [] : [i]);
    return failed.length ? { ok: false, reason: 'review supply checks failed', diff: `checks ${failed.join(',')} · ${failure}` } : { ok: true };
  },
}];
