import { deepStrictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { join } from 'node:path';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { WorldOnDemandReviewEvent, WorldSpotWorkReviewEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldScenarios as dailyReview } from './goal-guardian-ondemand-justify-proof.js';
import { checkRelayReview, checkReviewRegistration } from './GOAL-SPOT-COVERS-MOST-PROOF-relay.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-COVERS-MOST-PROOF',
  title: 'Daily guardian review measures a synthetic spot workday',
  async run(ctx) {
    const conductor = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    const train = join(ctx.universeRoot, 'land-graph');
    mkdirSync(conductor, { recursive: true });
    mkdirSync(train, { recursive: true });
    recordWorldEvents([{ event: 'world-actor', at: '2026-12-10T15:04:00.000Z', by: 'RES',
      actor: { id: 'host:local-worker', host: 'local-worker', kind: 'host', mode: 'owner', registered: true, meta: { paid: false } } }], resourceLedgerPath(ctx.universeRoot));
    const rows = (n: number, kind: string, shard = false) => Array.from({ length: n }, (_, i) => {
      const at = new Date(Date.parse('2026-12-10T15:04:00.000Z') + Math.floor(i * 86_400_000 / n)).toISOString();
      const host = i < 3 ? 'compute-keep' : i < 5 ? 'local-worker' : 'spot-worker';
      const spotCapable = i >= 3;
      return JSON.stringify(shard ? { at, event: kind, host, spotCapable } : { ts: at, kind, host, spotCapable });
    }).join('\n') + '\n';
    writeFileSync(join(conductor, 'events.jsonl'), rows(695, 'placed') + rows(783, 'pregate-done') + rows(530, 'review-done'));
    writeFileSync(join(train, 'train.jsonl'), rows(1002, 'train.shard', true));
    await checkReviewRegistration(ctx.universeRoot);
    await checkRelayReview();
    ctx.recorder.event('relay-reviews', { providers: ['terra', 'claude-acp', 'gemini-acp'], grok: 'minim5' });
    deepStrictEqual(await dailyReview[0]!.run(ctx), { ok: true });
    const ledger = readResourceLedger(resourceLedgerPath(ctx.universeRoot));
    const observed = ledger.filter((row): row is WorldSpotWorkReviewEvent => row.event === 'world-spot-work-review' && row.day === '2026-12-12');
    ctx.recorder.event('spot-workday', { rows: observed });
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    const keepReview = ledger.find((row): row is WorldOnDemandReviewEvent => row.event === 'world-on-demand-review' && row.host === 'compute-keep' && row.day === '2026-12-12');
    deepStrictEqual(keepReview && { decision: keepReview.decision, justification: keepReview.justification }, {
      decision: 'keep', justification: { workKind: 'landing', spotUnfitReason: 'Measured restart recovery exceeded the landing deadline in three interruptions', reviewDate: '2026-12-13' },
    });
    const attempts: string[] = [];
    const downFixed = createTrainCheck({
      now: () => Date.parse('2026-12-11T15:04:00Z'), ledger: () => {},
      check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
      shards: {
        health: { blocked: () => new Set(['compute-keep']), fail: () => {} },
        pool: async () => [{ host: 'compute-keep', spot: false }, { host: 'spot-a', spot: true }],
        run: async (_kind, host) => { attempts.push(host.host); return { verdict: 'green', detail: 'measured' }; },
      },
    }, { ...policy, check: { ...policy.check, shards: ['tsc'] } });
    const placed = await downFixed('c'.repeat(40), 'd'.repeat(40), [], false);
    deepStrictEqual(placed.verdict, 'green');
    deepStrictEqual(attempts, ['spot-a']);
    ctx.recorder.event('fixed-down', { review: keepReview, attempts });
    let tick = 0;
    const rehosts: number[] = [];
    let allSpotsLost = false;
    const check = createTrainCheck({
      now: () => Date.parse('2026-12-12T00:00:00Z') + Math.floor(tick * 86_400_000 / 1002),
      ledger: row => { if (row.event === 'train.shard-rehost') rehosts.push(tick); },
      check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
      shards: {
        pool: async () => [{ host: 'spot-a', spot: true }, ...(allSpotsLost ? [] : [{ host: 'local-a', spot: false }])],
        run: async (_kind, host) => host.host === 'spot-a' && (tick < 385 || allSpotsLost)
          ? { verdict: 'preempted', detail: 'spot interrupted' }
          : { verdict: 'green', detail: 'measured' },
      },
    }, { ...policy, check: { ...policy.check, shards: ['tsc'] } });
    let unmeasured = 0;
    for (tick = 0; tick < 1002; tick++) {
      const result = await check(tick.toString(16).padStart(40, '0'), 'd'.repeat(40), [], false);
      if (result.verdict === 'unmeasured') unmeasured++;
      if (tick < 385) deepStrictEqual(rehosts[tick], tick);
    }
    deepStrictEqual(rehosts.length, 385);
    if (unmeasured / 1002 >= 0.15) throw Error(`unmeasured shard share ${unmeasured}/1002 is not below 15%`);
    allSpotsLost = true;
    tick = 501;
    const lost = await check('e'.repeat(40), 'd'.repeat(40), [], false);
    deepStrictEqual(lost.verdict, 'unmeasured');
    const lostAttempts: string[] = [];
    const simultaneous = createTrainCheck({
      now: () => Date.parse('2026-12-12T12:00:00Z'), ledger: () => {},
      check: async () => ({ verdict: 'unmeasured', detail: 'unexpected combined check' }),
      shards: {
        pool: async () => [{ host: 'spot-a', spot: true }, { host: 'spot-b', spot: true }],
        run: async (_kind, host) => { lostAttempts.push(host.host); return { verdict: 'preempted', detail: 'simultaneous spot interruption' }; },
      },
    }, { ...policy, check: { ...policy.check, shards: ['tsc'] } });
    const simultaneousResult = await simultaneous('f'.repeat(40), 'd'.repeat(40), [], false);
    deepStrictEqual(simultaneousResult.verdict, 'unmeasured');
    deepStrictEqual(lostAttempts, ['spot-a', 'spot-b']);
    ctx.recorder.event('shard-day', { ticks: 1002, rehosts: rehosts.length, unmeasured, allSpotsLost: simultaneousResult.verdict, lostAttempts });
    const expectedCounts = [
      ['impl', { spot: 690, fixed: 3, local: 2, unknown: 0 }, 99.56834532374101],
      ['pregate', { spot: 778, fixed: 3, local: 2, unknown: 0 }, 99.61685823754789],
      ['shard', { spot: 997, fixed: 3, local: 2, unknown: 0 }, 99.7005988023952],
      ['review', { spot: 525, fixed: 3, local: 2, unknown: 0 }, 99.43396226415095],
      ['relay', null, null], ['maint', null, null],
    ];
    const actual = observed.map(row => [row.workKind, row.counts, row.spotCapablePercent]);
    const fixedOnly = [{ workKind: 'landing', reason: 'Measured restart recovery exceeded the landing deadline in three interruptions', reviewDate: '2026-12-13' }];
    for (const row of observed) deepStrictEqual(row.fixedOnly, fixedOnly);
    deepStrictEqual(actual.slice(0, 3), expectedCounts.slice(0, 3));
    deepStrictEqual(actual.slice(4), expectedCounts.slice(4));
    if (JSON.stringify(actual[3]) !== JSON.stringify(expectedCounts[3])) {
      return { ok: false, reason: 'daily review does not measure review events', diff: JSON.stringify({ actual: actual[3], expected: expectedCounts[3] }) };
    }
    return { ok: true };
  },
}];
