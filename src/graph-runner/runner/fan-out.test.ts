import { describe, expect, test } from 'bun:test';
import type { GraphRunState } from '../runner-types.js';
import {
  bindGraphV2StaticMapItem,
  bindGraphV2StaticMapItemWithInput,
  fanOutFailureDiagnostics,
} from './fan-out.js';

describe('RUNNER-SPLIT-FANOUT (src/graph-runner/runner/fan-out.ts)', () => {
  test('bindGraphV2StaticMapItem binds cloned item, skips out-of-range slots, and applies where filters', () => {
    const outputs = {
      source: { result: { items: [{ id: 'a', active: true }, { id: 'b', active: false }] } },
    };
    const slotCount = 3; // 출처: unit test fixture for 3-slot static map
    const bound = bindGraphV2StaticMapItem(
      {
        extra: 'keep',
        __graphV2MapItem: { over: '$source.result.items', index: 0, maxParallel: slotCount, as: 'entry' },
      },
      outputs,
    );
    expect(bound.skipped).toBeUndefined();
    expect(bound.nodeInput).toEqual({
      extra: 'keep',
      entry: { id: 'a', active: true },
      mapIndex: 0,
      mapCount: 2,
    });

    const skipped = bindGraphV2StaticMapItem(
      { __graphV2MapItem: { over: '$source.result.items', index: 2, maxParallel: slotCount, as: 'entry' } },
      outputs,
    );
    expect(skipped.skipped).toEqual({ index: 2, count: 2 });

    const filtered = bindGraphV2StaticMapItemWithInput(
      {
        __graphV2MapItem: {
          over: '$source.result.items',
          index: 1,
          maxParallel: slotCount,
          as: 'entry',
          where: { left: '$entry.active', op: '==', right: true },
        },
      },
      outputs,
      {},
    );
    expect(filtered.skipped).toEqual({ index: 1, count: 2, filteredOut: true });
  });

  test('fanOutFailureDiagnostics reports only failed branches with first output line', () => {
    const fanout = {
      branches: {
        okBranch: { status: 'completed', runId: 'r-ok', output: 'all good' },
        badBranch: { status: 'failed', runId: 'r-bad', error: 'exit 1', output: 'first line\nsecond line' },
        emptyFail: { status: 'failed', runId: 'r-empty' },
      },
    } as unknown as NonNullable<GraphRunState['fanOuts']>[string];

    expect(fanOutFailureDiagnostics(fanout)).toEqual([
      { nodeId: 'badBranch', runId: 'r-bad', error: 'exit 1', outputFirstLine: 'first line' },
      { nodeId: 'emptyFail', runId: 'r-empty', outputFirstLine: null },
    ]);
  });
});
