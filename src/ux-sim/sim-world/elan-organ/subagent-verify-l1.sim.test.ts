import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runStaticReviewScene } from './subagent-verify-l1.js';
import { prepareStaticReview } from '../../../worker/subagent-static-review.js';

let fake: string | undefined;
beforeAll(() => { fake = process.env.ELANOUS_TEST_FAKE_LLM; delete process.env.ELANOUS_TEST_FAKE_LLM; });
afterAll(() => { if (fake === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM; else process.env.ELANOUS_TEST_FAKE_LLM = fake; });
for (const kind of ['shared', 'write', 'stale', 'missing', 'cold'] as const) {
  test(`L1 subagent entry: ${kind}`, async () => {
    expect(await runStaticReviewScene(kind, () => {})).toEqual({ ok: true });
  });
}
test('missing or inconsistent verdict never yields a passing receipt; release revokes reads', async () => {
  const scope = await prepareStaticReview({ verb: 'verify', targetSha: 'a'.repeat(40) }, {
    acquire: async (targetSha) => ({ targetSha, readOnly: true, sharedHit: true,
      readGit: async () => 'source', release: async () => {} }),
  }, () => {});
  await scope.dispatchTool('SnapshotRead', { operation: 'tree' });
  for (const text of ['null', 'Done', '{"verdict":"pass","findings":["broken"]}', '{"verdict":"fail","findings":[]}']) {
    expect(scope.finish(true, text).ok).toBe(false);
  }
  expect(scope.finish(false, '{"verdict":"pass","findings":[]}').ok).toBe(false);
  await expect(scope.dispatchTool('Write', {})).rejects.toMatchObject({ code: 'EACCES' });
  await expect(scope.dispatchTool('SnapshotRead', { operation: 'show', path: '../outside' })).rejects.toMatchObject({ code: 'EACCES' });
  await scope.release();
  await expect(scope.dispatchTool('SnapshotRead', { operation: 'tree' })).rejects.toMatchObject({ code: 'EACCES' });
});

test('non-string SnapshotRead operations are refused without reads and fail the receipt', async () => {
  let reads = 0;
  const events: Record<string, unknown>[] = [];
  const scope = await prepareStaticReview({ verb: 'verify', targetSha: 'a'.repeat(40) }, {
    acquire: async (targetSha) => ({ targetSha, readOnly: true, sharedHit: true,
      readGit: async () => { reads++; return 'source'; }, release: async () => {} }),
  }, row => events.push(row));
  for (const operation of [['show'], ['tree'], { toString: () => 'show' }, null, 0]) {
    await expect(scope.dispatchTool('SnapshotRead', { operation, path: '../outside' })).rejects.toMatchObject({ code: 'EACCES' });
  }
  expect(reads).toBe(0);
  expect(events.filter(row => row.event === 'snapshot.refused')).toHaveLength(5);
  const receipt = scope.finish(true, '{"verdict":"pass","findings":[]}');
  expect(receipt.ok).toBe(false);
  expect(JSON.parse(receipt.text)).toMatchObject({ event: 'review.receipt', reviewed: false, verdict: 'incomplete' });
  await scope.release();
});
