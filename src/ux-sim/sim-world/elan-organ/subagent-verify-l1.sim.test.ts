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
