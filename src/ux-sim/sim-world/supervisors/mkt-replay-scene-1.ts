import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import {
  assertZeroLookahead,
  loadMarketReplayScene,
  LookaheadViolationError,
  runMarketReplayScene,
} from '../../../domains/mkt-replay-scene-1.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE_YAML = join(REPO, 'graphs/policies/mkt-replay-scene-1.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-REPLAY-SCENE-1',
    title: '2022 Fed-KRW accelerated fake-clock replay: byte-identical, 0 lookahead, L3 pending-approval only',
    async run(ctx) {
      const scene = loadMarketReplayScene(SCENE_YAML);
      const run1 = runMarketReplayScene(scene);
      const run2 = runMarketReplayScene(scene);

      let lookaheadBlocked = false;
      try {
        assertZeroLookahead(scene.clock.startEpochMs, [
          { eventId: `ev:future:${ctx.seed}`, eventMs: scene.clock.startEpochMs + scene.clock.dayMs },
        ]);
      } catch (err) {
        lookaheadBlocked = err instanceof LookaheadViolationError;
      }

      ctx.recorder.event('mkt.replay.scene1', {
        sceneId: run1.sceneId,
        byteIdentical: run1.serializedBytes === run2.serializedBytes,
        lookaheadCount: run1.lookaheadCount,
        lookaheadBlocked,
        memories: run1.memories.length,
        l3Proposals: run1.l3Proposals.length,
        sceneScore: run1.sceneScore,
      });

      const allL3PendingOnly = run1.l3Proposals.length > 0
        && run1.l3Proposals.every((p) => p.status === 'pending_approval' && !p.executed && !p.liveExecutionAllowed);

      const ok = run1.serializedBytes === run2.serializedBytes
        && run1.canonicalHash === run2.canonicalHash
        && run1.lookaheadCount === 0
        && lookaheadBlocked
        && run1.memories.length === scene.events.length
        && run1.passed
        && allL3PendingOnly;

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: '2022 Fed-KRW replay failed byte-identity, lookahead, or L3 pending-approval invariant',
            diff: JSON.stringify({
              byteIdentical: run1.serializedBytes === run2.serializedBytes,
              lookaheadCount: run1.lookaheadCount,
              lookaheadBlocked,
              sceneScore: run1.sceneScore,
              allL3PendingOnly,
            }),
          };
    },
  },
];
