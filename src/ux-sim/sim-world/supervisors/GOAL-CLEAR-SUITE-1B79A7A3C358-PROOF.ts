import assert from 'node:assert/strict';
import { simWorldScenarios as landed } from '../ops/clear-suite-1b79a7a3c358.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-CLEAR-SUITE-1B79A7A3C358-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'C1 E1 U1 · the reading of a suite run and fleet-conductor capsule retry/PR harvest for CLEAR-SUITE-1B79A7A3C358',
    async run(ctx) {
      const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> | undefined }> = [];
      const wrappedCtx = {
        ...ctx,
        recorder: {
          ...ctx.recorder,
          event(kind: string, data?: Readonly<Record<string, unknown>>) {
            events.push({ kind, data });
            ctx.recorder.event(kind, data);
          },
        },
      };
      const result = await landed[0]!.run(wrappedCtx);
      if (!result.ok) return result;
      try {
        const verified = events.find((e) => e.kind === 'clear-suite.verified')?.data as
          | { pinned?: boolean; batches?: number; status?: string; pr?: number }
          | undefined;
        assert.ok(verified, 'expected clear-suite.verified event');
        assert.equal(verified.pinned, true, 'E1: retry capsule must stay pinned after first capsule failed');
        assert.equal(verified.batches, 2, 'E1: expected 2 batches (initial + retry)');
        assert.equal(verified.status, 'done', 'U1: fleet conductor must harvest CLEAR-SUITE-1B79A7A3C358 as done');
        assert.equal(verified.pr, 50454, 'U1: fleet conductor must harvest PR 50454');
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure('GOAL-CLEAR-SUITE-1B79A7A3C358-PROOF verification failed', msg);
      }
    },
  },
];
