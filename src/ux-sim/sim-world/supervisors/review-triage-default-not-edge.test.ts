import { expect, test } from 'bun:test';
import { runTriageTick } from './review-fail-auto-classify.js';
import { simWorldScenarios } from './review-triage-default-not-edge.js';

test('REVIEW-TRIAGE-DEFAULT-NOT-EDGE scene is green', async () => {
  const r = await simWorldScenarios[0]!.run({} as never);
  expect(r, JSON.stringify(r)).toEqual({ ok: true });
}, 120000);

test('a contract edge in the same review leaves an unmatched finding pinned for repair', async () => {
  const pr = 46229;
  const edge = '지정 기간이 끝나도 E1 의 `holder` 판정이 바뀌지 않는다.';
  const unmatched = 'The configured target is ignored when the request is processed.';
  const result = await runTriageTick([{ pr, expect: 'repair', findings: [edge, unmatched] }]);

  expect(result.triaged.get(pr)).toEqual([
    { cls: 'edge', rule: 'contract-edge' },
    { cls: 'unclassified', rule: 'default' },
  ]);
  expect(result.verdict.get(pr)).toBe('repair');
  expect(result.waived).toEqual([]);
});
