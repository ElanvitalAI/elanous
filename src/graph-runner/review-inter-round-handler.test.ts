// IMPLEMENT-REVIEW-SUBGRAPH-ONE slice 1 — graphs/units/review-inter-round.yaml runs through production runGraph with
// `handler:review-inter-round`; each round history reaches the expected verdict exit. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { ROUND_VERDICTS } from '../kit/review-loop/inter-round.js';
import { REVIEW_INTER_ROUND_UNIT, runReviewInterRoundUnit, selfImplementReviewRounds, createReviewInterRoundHandler } from './review-inter-round-handler.js';

const SAME_CORE = '`src/a.ts` 의 parseRow 가 빈 입력에서 null 을 반환해 호출자가 터진다';
const verdictOf = async (history: Array<string[] | undefined>, extra: Record<string, unknown> = {}) =>
  runReviewInterRoundUnit({ pr: 7, rounds: selfImplementReviewRounds(history, 'judge'), ...extra });

describe('review-inter-round@1 — one verdict node for every body', () => {
  test('the unit exits are exactly the policy verdicts ⊕ unmeasured', () => {
    const doc = parse(readFileSync(REVIEW_INTER_ROUND_UNIT, 'utf8')) as { unit: { exits: string[] } };
    expect(doc.unit.exits).toEqual([...ROUND_VERDICTS, 'unmeasured']);
  });

  test('a self-implement stop after three rounds of the same core finding is a brain-swap, not a dead stop', async () => {
    const v = await verdictOf([[SAME_CORE], [SAME_CORE], [SAME_CORE]]);
    expect(v.verdict).toBe('brain-swap');
    expect(v.prescription?.actor).toBe('DSP');
  });

  test('scope ⊕ edge findings split; proof demands prove; new findings continue', async () => {
    expect((await verdictOf([['첫 결함 하나'], ['out of scope: 별도 기능 X 를 넣어라', '동시 실행 시 경합이 난다']])).verdict).toBe('split');
    expect((await verdictOf([['첫 결함 하나'], ['시뮬레이션은 실제 경로를 검증하지 못한다']])).verdict).toBe('prove');
    expect((await verdictOf([['첫 결함 하나'], ['전혀 다른 둘째 결함 qwerty']])).verdict).toBe('continue');
  });

  test('the unit returns each classified finding, not only aggregate counts', async () => {
    const handler = createReviewInterRoundHandler();
    const result = await handler({ graphId: 'review-inter-round', runId: 'test', nodeId: 'triage', outputs: {}, input: {
      context: { rounds: selfImplementReviewRounds([['old defect'], ['out of scope: separate feature', SAME_CORE]]) },
    } });
    expect((result.result as { findings: Array<{ text: string; class: string }> }).findings).toEqual([
      expect.objectContaining({ text: 'out of scope: separate feature', class: 'scope' }),
      expect.objectContaining({ text: SAME_CORE, class: 'core' }),
    ]);
  });

  test('nothing to judge is unmeasured — never a guess', async () => {
    expect((await verdictOf([[SAME_CORE]])).verdict).toBe('unmeasured');
    expect((await verdictOf([])).verdict).toBe('unmeasured');
    expect(selfImplementReviewRounds([undefined, ['x']]).map(r => r.head)).toEqual(['round-1']);
  });
});
