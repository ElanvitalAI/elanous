import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CountdownConditions, CountdownStage } from '../../scripts/release-loop/release-countdown.js';
import {
  armReleaseReadinessTrigger,
  evaluateReleaseReadinessTrigger,
  releaseReadinessDedupeKey,
} from './trigger-release-readiness.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function fullReadyConditions(): CountdownConditions {
  return {
    schedule: { present: true, exempt: false },
    baseSha: { expected: 'abcdef123456', actual: 'abcdef123456' },
    image: { ready: true, detail: 'image ready' },
    traffic: { prepped: true, detail: 'traffic prepped' },
    hosts: [{ host: 'worker-a', reachable: true }],
    credentials: { npmTokenFile: true, ghAuth: true },
    approvalMarker: 'OP-GO-0.4.3',
  };
}

describe('TRIGGER-RELEASE-READINESS (Trigger 6)', () => {
  test('holds on partial STAGE_CONDITIONS and respects clock as constraint (earliest + blackout)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trig-rel-ready-hold-'));
    temps.push(dir);
    const version = '0.4.3';
    const t0 = Date.parse('2026-12-01T03:30:00.000Z');

    // Missing/unready conditions -> held
    const partial = evaluateReleaseReadinessTrigger(version, 'gate', {
      schedule: { present: true, exempt: false },
      baseSha: { expected: 'abc', actual: 'abc' },
      image: { ready: false, detail: 'building' },
    });
    expect(partial.ready).toBe(false);
    expect(partial.countdown.holds.some(h => h.code === 'IMAGE_NOT_READY')).toBe(true);
    expect(partial.countdown.holds.some(h => h.code === 'TRAFFIC_NOT_PREPPED')).toBe(true);

    // All conditions GO, but before earliestAtMs -> held by clock constraint
    const tooEarly = await armReleaseReadinessTrigger(
      {
        version,
        stage: 'cut',
        conditions: fullReadyConditions(),
        clock: { nowMs: t0, earliestAtMs: t0 + 60_000 }, // 출처: 내부 문서 `GRAPH-SCHEDULER`
      },
      { registryRoot: dir, stateRoot: dir },
    );
    expect(tooEarly.status).toBe('held');
    if (tooEarly.status === 'held') {
      expect(tooEarly.clockHolds.map(h => h.code)).toEqual(['CLOCK_BEFORE_EARLIEST']);
    }

    // All conditions GO, but inside blackout window -> held by clock constraint
    const blackout = await armReleaseReadinessTrigger(
      {
        version,
        stage: 'publish',
        conditions: fullReadyConditions(),
        clock: {
          nowMs: t0,
          blackoutWindows: [{ startMs: t0 - 60_000, endMs: t0 + 60_000, reason: 'maintenance-freeze' }], // 출처: 내부 문서 `GRAPH-SCHEDULER`
        },
      },
      { registryRoot: dir, stateRoot: dir },
    );
    expect(blackout.status).toBe('held');
    if (blackout.status === 'held') {
      expect(blackout.clockHolds.map(h => h.code)).toEqual(['CLOCK_BLACKOUT_WINDOW']);
    }
  });

  test('arms exactly 1 run per stage (cut/gate/publish) with dedupeKey release:<v>:<stage> and concurrent two-door call yields duplicate=1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'trig-rel-ready-dedupe-'));
    temps.push(dir);
    const version = '0.4.3';
    const stages: readonly CountdownStage[] = ['cut', 'gate', 'publish'];
    const launched: Array<{ stage: CountdownStage; dedupeKey: string; runId: string; door: string }> = [];

    for (const stage of stages) {
      const [doorA, doorB] = await Promise.all([
        armReleaseReadinessTrigger(
          { version, stage, conditions: fullReadyConditions(), door: 'countdown-poll' },
          {
            registryRoot: dir,
            stateRoot: dir,
            launch: async (ctx) => { launched.push({ stage: ctx.stage, dedupeKey: ctx.dedupeKey, runId: ctx.runId, door: ctx.door }); },
          },
        ),
        armReleaseReadinessTrigger(
          { version, stage, conditions: fullReadyConditions(), door: 'release-cli' },
          {
            registryRoot: dir,
            stateRoot: dir,
            launch: async (ctx) => { launched.push({ stage: ctx.stage, dedupeKey: ctx.dedupeKey, runId: ctx.runId, door: ctx.door }); },
          },
        ),
      ]);

      const statuses = [doorA.status, doorB.status].sort();
      expect(statuses).toEqual(['armed', 'duplicate']);
      if (doorA.status !== 'held' && doorB.status !== 'held') {
        expect(doorA.dedupeKey).toBe(releaseReadinessDedupeKey(version, stage));
        expect(doorB.dedupeKey).toBe(`release:${version}:${stage}`);
        expect(doorA.runId).toBe(doorB.runId);
      }
    }

    expect(launched).toHaveLength(3); // 출처: 내부 문서 `GRAPH-SCHEDULER` (1 run per stage: cut, gate, publish)
    expect(launched.map(x => x.dedupeKey)).toEqual([
      'release:0.4.3:cut',
      'release:0.4.3:gate',
      'release:0.4.3:publish',
    ]);
  });
});
