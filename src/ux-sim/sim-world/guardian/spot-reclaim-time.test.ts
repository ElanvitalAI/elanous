import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { driveSpotReclaimLifecycle } from './spot-reclaim-time.js';

const TEMP_DIRS: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  TEMP_DIRS.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of TEMP_DIRS.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('SPOT-WATCH-RECLAIM-TIME-3 guardian scene drivers', () => {
  test('actual-time expiry: 13:17 reclaim observed at 16:30 holds during 13:45 window and allows 16:48 spot launch through real handlers', async () => {
    const dir = makeTempDir('spot-reclaim-actual-');
    const result = await driveSpotReclaimLifecycle({
      universeDir: dir,
      observedAt: '2026-12-08T16:30:00.000Z',
      workers: [
        {
          host: 'spot-a',
          offerId: 'aws-spot-r8g-2xl-a',
          zone: 'ap-northeast-2a',
          cloudPayload: {
            state: 'terminated',
            transitionTime: '2026-12-08T13:17:00.000Z',
            reason: 'Server.SpotInstanceTermination',
          },
        },
        {
          host: 'spot-b',
          offerId: 'aws-spot-r8g-2xl-b',
          zone: 'ap-northeast-2b',
          cloudPayload: {
            state: 'terminated',
            lastStopTimestamp: '2026-12-08T13:17:00.000Z',
            reason: 'Server.SpotInstanceTermination',
          },
        },
        {
          host: 'spot-notice',
          offerId: 'gcp-spot-c2d-16-c',
          provider: 'gcp',
          type: 'c2d-standard-16',
          zone: 'asia-northeast3-c',
          noticePayload: {
            schema: 1,
            host: 'spot-notice',
            reason: 'spot-preempt',
            source: 'aws-instance-action',
            noticeAt: '2026-12-08T13:17:00.000Z',
            goneBy: '2026-12-08T16:55:00.000Z',
          },
        },
      ],
      checkTimes: ['2026-12-08T13:45:00.000Z', '2026-12-08T16:48:00.000Z'],
      preferredOfferId: 'aws-spot-r8g-2xl-c',
    });

    // Existing YAML policy values preserved verbatim in isolated temp config.
    expect(existsSync(result.universe.policyFile)).toBe(true);
    expect(result.universe.policy.massPreemption).toEqual({ count: 2, hostCount: 7, windowMin: 30, holdMin: 60 });
    expect(result.universe.policy.price.onDemandFallback).toBe(true);

    expect(result.preemptions).toEqual([
      {
        host: 'spot-a',
        t: '2026-12-08T13:17:00.000Z',
        at: '2026-12-08T13:17:00.000Z',
        seenAt: '2026-12-08T16:30:00.000Z',
        source: 'cloud-api:terminated:Server.SpotInstanceTermination',
        timeSource: 'cloud',
      },
      {
        host: 'spot-b',
        t: '2026-12-08T13:17:00.000Z',
        at: '2026-12-08T13:17:00.000Z',
        seenAt: '2026-12-08T16:30:00.000Z',
        source: 'cloud-api:terminated:Server.SpotInstanceTermination',
        timeSource: 'cloud',
      },
      {
        host: 'spot-notice',
        t: '2026-12-08T13:17:00.000Z',
        at: '2026-12-08T13:17:00.000Z',
        seenAt: '2026-12-08T16:30:00.000Z',
        source: 'aws-instance-action',
        timeSource: 'notice',
      },
    ]);

    const at1345 = result.checks[0]!;
    expect(at1345.checkAt).toBe('2026-12-08T13:45:00.000Z');
    expect(at1345.holdBeforeLaunch).toBe('mass preemption (3 pools in 30분) — spot held to 2026-12-08T14:17:00.000Z');
    // SPOT-PREEMPT-HOLD-PER-PROVIDER (#47257) + CLOUD-SPOT-PRICE-STABILITY-SCORE-V2 (#49730):
    // AWS ap-northeast-2 is held until 14:17, while GCP asia-northeast3 (1 pool) stays open with its quoted spot price.
    expect(at1345.launchedOffers.map((o) => [o.offerId, o.market])).toEqual([['gcp-spot-c2d-16-b', 'spot']]);

    const at1648 = result.checks[1]!;
    expect(at1648.checkAt).toBe('2026-12-08T16:48:00.000Z');
    expect(at1648.holdBeforeLaunch).toBeNull();
    expect(at1648.guardOut.outcome).toBe('candidates');
    expect(at1648.decideOut.outcome).toBe('launch');
    expect(at1648.launchOut.outcome).toBe('ok');
    expect(at1648.launchedOffers.map((o) => [o.offerId, o.market])).toEqual([['aws-spot-r8g-2xl-c', 'spot']]);
    expect(at1648.skippedSpotReasons).toEqual([]);
  });

  test('seen-time fallback: missing cloud timestamp sets t=seenAt with source=seen and holds 16:48 spot offers until 17:30', async () => {
    const dir = makeTempDir('spot-reclaim-seen-');
    const result = await driveSpotReclaimLifecycle({
      universeDir: dir,
      observedAt: '2026-12-08T16:30:00.000Z',
      workers: [
        {
          host: 'spot-c',
          offerId: 'aws-spot-r8g-2xl-a',
          zone: 'ap-northeast-2a',
          cloudPayload: { state: 'terminated', reason: 'Server.SpotInstanceTermination' },
        },
        {
          host: 'spot-d',
          offerId: 'aws-spot-r8g-2xl-b',
          zone: 'ap-northeast-2b',
          cloudPayload: { state: 'terminated', reason: 'Server.SpotInstanceTermination' },
        },
      ],
      checkTimes: ['2026-12-08T16:48:00.000Z'],
      preferredOfferId: 'aws-spot-r8g-2xl-c',
    });

    expect(result.universe.policy.massPreemption).toEqual({ count: 2, hostCount: 7, windowMin: 30, holdMin: 60 });
    expect(result.preemptions).toEqual([
      {
        host: 'spot-c',
        t: '2026-12-08T16:30:00.000Z',
        at: '2026-12-08T16:30:00.000Z',
        seenAt: '2026-12-08T16:30:00.000Z',
        source: 'seen',
        timeSource: 'seen',
      },
      {
        host: 'spot-d',
        t: '2026-12-08T16:30:00.000Z',
        at: '2026-12-08T16:30:00.000Z',
        seenAt: '2026-12-08T16:30:00.000Z',
        source: 'seen',
        timeSource: 'seen',
      },
    ]);

    const at1648 = result.checks[0]!;
    expect(at1648.holdBeforeLaunch).toBe('mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z');
    // SPOT-PREEMPT-HOLD-PER-PROVIDER (#47257) + CLOUD-SPOT-PRICE-STABILITY-SCORE-V2 (#49730):
    // AWS ap-northeast-2 is held until 17:30, so launch falls over to an open GCP spot offer.
    expect(at1648.launchedOffers.map((o) => [o.offerId, o.market])).toEqual([['gcp-spot-c2d-16-b', 'spot']]);
    const held = result.universe.policy.offers.filter(o => o.provider === 'aws' && o.market === 'spot');
    expect(at1648.skippedSpotReasons).toEqual(held.map(o =>
      `${o.id}:mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z · ${o.provider}/${o.region}`));
  });

  test('synthetic-event processing: guardian/SPOT-RECLAIM-TIME-EVENT SimKit scene passes both engines', async () => {
    const stateRoot = makeTempDir('spot-reclaim-simkit-');
    const summary = await runSimWorlds({
      worldId: 'guardian',
      only: 'SPOT-RECLAIM-TIME-EVENT',
      stateRoot,
      runId: 'spot-reclaim-time-event',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });

    expect(summary.scenarios.map((row) => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { kind: string; data: unknown });
      const recorded = events.find((e) => e.kind === 'guardian.spot-reclaim-time-event');
      expect(recorded?.data).toEqual({
        policyMassPreemption: { count: 2, hostCount: 7, windowMin: 30, holdMin: 60 },
        actual1648Hold: null,
        actual1648LaunchedOffer: 'aws-spot-r8g-2xl-c',
        actual1648LaunchedMarket: 'spot',
        seenFallback1648Hold: 'mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z',
        seenFallback1648Market: 'spot',
      });
    }
  });
});
