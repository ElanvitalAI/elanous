import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import {
  assertZeroLookahead,
  loadMarketReplayScene,
  LookaheadViolationError,
  runMarketReplayScene,
} from './mkt-replay-scene-1.js';

const REPO = resolve(import.meta.dir, '../..');
const SCENE_YAML = join(REPO, 'graphs/policies/mkt-replay-scene-1.yaml');

describe('MKT-REPLAY-SCENE-1 — 2022 Fed-KRW accelerated fake-clock replay, 0 lookahead & L3 approval gate', () => {
  test('replays 2022 Fed-KRW scene end-to-end with byte-identical output, 0 lookahead, event->outcome memory, and scene score', () => {
    const scene = loadMarketReplayScene(SCENE_YAML);
    const run1 = runMarketReplayScene(scene);
    const run2 = runMarketReplayScene(scene);

    expect(run1.serializedBytes).toBe(run2.serializedBytes);
    expect(run1.canonicalHash).toBe(run2.canonicalHash);
    expect(run1.lookaheadCount).toBe(0);
    expect(run1.processedEvents).toBe(4);
    expect(run1.memories.length).toBe(4);
    expect(run1.directionalHitRate).toBe(1);
    expect(run1.sceneScore).toBe(100);
    expect(run1.passed).toBe(true);

    for (const mem of run1.memories) {
      expect(mem.resolvedAtMs).toBeGreaterThan(mem.decidedAtMs);
      expect(mem.hit).toBe(true);
    }

    expect(run1.l3Proposals.length).toBe(3);
    for (const prop of run1.l3Proposals) {
      expect(prop.status).toBe('pending_approval');
      expect(prop.liveExecutionAllowed).toBe(false);
      expect(prop.executed).toBe(false);
      expect(prop.disclaimer).toContain('투자 권유 아님');
    }
  });

  test('fails closed with LookaheadViolationError if any future event timestamp leaks into visible decision state', () => {
    const nowMs = 1655251200000;
    const futureMs = nowMs + 86400000;
    expect(() =>
      assertZeroLookahead(nowMs, [
        { eventId: 'ev:present', eventMs: nowMs },
        { eventId: 'ev:future-leak', eventMs: futureMs },
      ]),
    ).toThrow(LookaheadViolationError);
  });
});
