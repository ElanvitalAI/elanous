import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createBodyHandler } from '../../../graph-runner/body-handler.js';
import { organAggregateHandler } from '../../../kit/elan-organ/aggregate.js';
import { runGraph } from '../../../graph-runner/runner.js';

import type { SimWorldRecorder, SimWorldScenario } from '../types.js';

const graph = resolve(import.meta.dir, '../../../../graphs/work/make-review-verify/graph.yaml');

interface MakeReviewVerifyInput {
  ask: string;
  context: { workdir: string; focused_test: string };
}

export async function runMakeReviewVerify(universeRoot: string, record: SimWorldRecorder['event']) {
  for (const [lastReview, verification, expectedTail] of [
    ['PASS', 'PASS', ['verify', 'aggregate', 'done']],
    ['PASS', 'FAIL', ['verify', 'failed']],
    ['FAIL', 'PASS', ['failed']],
    ['invalid', 'PASS', ['failed']],
  ] as const) {
    const root = join(universeRoot, `make-review-verify-${lastReview}-${verification}`);
    const workdir = join(root, 'work');
    const calls: string[] = [];
    let reviews = 0;
    mkdirSync(workdir, { recursive: true });
    const handler = createBodyHandler({
      installed: () => true,
      doors: {
        mission: async (req) => {
          calls.push(req.body);
          writeFileSync(join(workdir, 'result.ts'), 'export const value = 1;\n');
          writeFileSync(join(workdir, 'fixture.test.ts'), `import { expect, test } from 'bun:test';
            import { value } from './result';
            test('implementation value', () => expect(value).toBe(${verification === 'PASS' ? 1 : 2}));
          `);
          return { ended: 'ok', text: 'Made the change.' };
        },
        acp: async (req) => {
          calls.push(req.body);
          assert.ok(req.handoffIn);
          return { ended: 'ok', text: ++reviews < 3 ? 'FAIL' : lastReview };
        },
        'fleet-child-harness': async (req) => {
          calls.push(req.body);
          assert.ok(req.handoffIn);
          assert.equal(req.focusedTest, 'fixture.test.ts');
          const cwd = join(root, 'child');
          mkdirSync(cwd);
          const child = await runGraph(resolve(import.meta.dir, '../../../../graphs/work/focused-test.yaml'), {
            input: { ask: req.focusedTest, context: { workdir: cwd, artifacts: join(root, 'child-artifacts'), handoff_ref: req.handoffRef } },
            deps: { root },
          });
          assert.deepEqual(child.path, ['test', verification === 'PASS' ? 'done' : 'failed']);
          return { ended: 'ok', text: child.status === 'done' ? 'PASS' : 'FAIL' };
        },
      },
    });
    const input: MakeReviewVerifyInput = { ask: 'Add the result module', context: { workdir, focused_test: 'fixture.test.ts' } };
    const result = await runGraph(graph, { input, deps: { root, inProcessHandlers: { body: handler, 'organ-aggregate': organAggregateHandler } } });
    record('hetero.make-review-verify', { lastReview, verification, calls, path: result.path, status: result.status });
    assert.deepEqual(result.path, ['make', 'review', 'review', 'review', ...expectedTail]);
    assert.equal(result.status, verification === 'PASS' && lastReview === 'PASS' ? 'done' : 'failed');
    assert.deepEqual(calls, ['codex', 'claude-acp', 'claude-acp', 'claude-acp', ...(lastReview === 'PASS' ? ['child-harness'] : [])]);
    if (result.status === 'done') {
      assert.deepEqual(result.unitCalls?.map(({ node, unit, exit }) => ({ node, unit, exit })),
        [{ node: 'aggregate', unit: 'aggregate', exit: 'done' }]);
    }
  }
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HETERO-M2-BODY-ADAPTER-5',
  title: 'Review the implementation at most three times, then verify and aggregate',
  run: (ctx) => runMakeReviewVerify(ctx.universeRoot, (kind, data) => ctx.recorder.event(kind, data)),
}];
