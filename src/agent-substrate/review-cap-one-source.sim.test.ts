import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readReviewLoopState } from '../kit/review-loop/index.js';
import { liveStageSlotsPolicy, stageSlotsSnapshotPath } from '../kit/stage-slots/live.js';
import { loadCard } from '../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../loop-agent/memory.js';
import { tickAgent } from '../loop-agent/runtime.js';
import { supervisorDef } from '../loop-agent/v3/supervisor.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../loop-agent/v3/review-loop-kind.js';

const observedAt = new Date('2026-12-07T12:05:00+09:00');
const guardianCap = 20; // 출처: #43694 stage-slots snapshot contract · Dec 7 12:0x incident
const waiting = 57; // 출처: #43694 stage-slots snapshot contract · Dec 7 12:0x incident

for (const stale of [false, true]) {
  test(`Dec 7 review tick with a ${stale ? 'stale' : 'fresh'} guardian snapshot`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'review-cap-one-source-'));
    try {
      const { card, graph, policies, refused } = supervisorDef(loadCard('review-loop'));
      expect(refused).toBeUndefined();
      expect(graph).toBeDefined();
      const slotRoot = join(stateRoot, 'slots');
      mkdirSync(slotRoot);
      expect(readdirSync(slotRoot)).toEqual([]);

      const snapshot = stageSlotsSnapshotPath(stateRoot);
      mkdirSync(dirname(snapshot), { recursive: true });
      writeFileSync(snapshot, JSON.stringify({
        at: stale ? '2026-12-06T12:05:00+09:00' : observedAt.toISOString(),
        stages: { review: { cap: guardianCap, why: 'incident fixture' } },
      }));

      const started: string[] = [];
      const live = liveReviewLoopDeps({ stateRoot, card }, {
        slotRoot,
        now: () => observedAt.getTime(),
        resolveRepo: () => ({ root: null, slug: null }),
        spawnReview: args => {
          started.push(args[2]!); // 출처: #43694 self review argv contract
          return { pid: process.pid, unref: () => {} };
        },
      });
      const body = createReviewLoopBody({ stateRoot, card }, {
        ...live,
        // #50549 (REVIEW-WAIT-FOR-HOST-ROOM) ⊕ #49175 (REVIEW-LEAD-ELASTIC-FLEET): this test checks the guardian slot cap without a fleet host registry.
        hostRoom: () => null,
        fleetRoom: undefined,
        landRows: () => Array.from({ length: waiting }, (_, index) => ({
          pr: index + 1,
          head: 'a'.repeat(40), // 출처: #43694 Git SHA fixture
          at: observedAt.toISOString(),
          event: 'decision',
          cls: 'review-required',
        })),
        decide: pr => ({
          pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {},
          claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '', // 출처: #43694 deterministic reviewer fixture
        }),
        authorFamilies: () => [],
        landQueueP0: () => new Set(),
        judgeRequests: () => [],
        trainRequests: () => [],
        result: () => null,
        overCap: () => null,
      });
      const review = liveStageSlotsPolicy().stages.review!;
      const expectedSlots = stale ? Math.min(review.ceiling, Math.max(review.floor, review.start)) : guardianCap;
      // #46188 (REVIEW-LOOP-TICK-CEILING): without a GUARDIAN review-loop.max_per_tick knob, one tick caps actions at review.ceiling.
      const expectedTick = Math.min(expectedSlots, review.ceiling);
      expect(live.freeSlots()).toBe(expectedSlots);
      const report = await tickAgent(card, body, {
        memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
        post: () => null,
        beat: () => {},
      }, observedAt, { graph, policies });

      expect(report.level).toBe('live');
      expect(report.planned).toBe(expectedTick);
      expect(report.acted).toHaveLength(expectedTick);
      expect(new Set(started).size).toBe(expectedTick);
      const state = readReviewLoopState(agentHome(stateRoot, card.id));
      expect(state.kpi?.review_waiting).toBe(waiting - expectedTick);
      expect(state.runs).toHaveLength(expectedTick);
      expect(live.freeSlots()).toBe(expectedSlots - expectedTick);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
}
