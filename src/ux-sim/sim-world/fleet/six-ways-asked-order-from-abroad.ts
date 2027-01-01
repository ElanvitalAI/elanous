import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

// Fictional member responses and judge, not the subscription result.
const draft = '상품과 포장 2,080,000원. 관세 부담자는 미정이며 운송비는 별도입니다.';
const discovery = '내장 리튬 배터리 때문에 운송사에 수용 여부와 조건을 확인해야 합니다. 견적의 운송 조건과 비용을 다시 확인합니다.';
const delivery = '개별 포장 40개는 합계 24kg, 각각 22×12×7cm입니다. 합포장 크기와 3주 도착 가능 여부는 운송사 확인이 필요합니다.';
const final = '고객님, 상품과 포장 합계는 2,080,000원이며 운송비는 배터리 운송 조건 확인 후 별도 안내합니다. 관세 부담 주체와 배송 목적지를 알려주시겠어요? 첫 거래는 발송 전 결제를 제안합니다. 3주 도착은 확인 후 안내합니다. 수출 서류는 관세사에게, 세금은 세무사에게 확인하겠습니다.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-ORDER-FROM-ABROAD', title: 'An overseas order changes hands', async run(ctx) {
    const source = readFileSync('docs/evidence/six-ways/asked-order-from-abroad/question.yaml', 'utf8');
    const file = join(ctx.universeRoot, 'question.yaml'); writeFileSync(file, source);
    const prompts: string[] = []; let time = 0, row: any;
    const compare: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() {},
      async launch({ task }) {
        prompts.push(task.prompt); time += 1000;
        if (task.taskId === 'compare-alone') return { ok: true, output: final, ran: { on: 'test', body: ['subscription-fixture'] } };
        const ask = JSON.parse(task.prompt);
        const next: Record<string, object> = {
          'pattern-1': { done: draft, open: '서류 확인', to: 'papers', refusal: '서류는 담당 범위 밖' },
          'pattern-2': { done: discovery, open: '운송 확인', to: 'delivery', refusal: '운송은 담당 범위 밖' },
          'pattern-3': { done: delivery, open: '결제와 최종 답변', to: 'payment', refusal: '결제는 담당 범위 밖' },
          'pattern-4': { done: final, open: '', result: final },
        };
        assert.ok(next[task.taskId], `expected a known handoff step, observed ${task.taskId}`);
        if (task.taskId === 'pattern-2') assert.ok(ask.done.includes(draft), `expected earlier draft at papers, observed ${ask.done}`);
        if (task.taskId === 'pattern-3') assert.ok(ask.done.includes(discovery), `expected battery discovery at delivery, observed ${ask.done}`);
        return { ok: true, output: JSON.stringify(next[task.taskId]), ran: { on: 'test', body: ['subscription-fixture'] } };
      },
      async judge(prompt) {
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        return JSON.stringify({ points: data.answers.map((answer: string) => data.points.map(() => ({ status: 'found', quote: answer }))), falseClaims: [[], []] });
      },
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    for (const side of ['way', 'alone']) {
      const result = row[side];
      assert.equal(result.status, 'done', `expected ${side} done, observed ${JSON.stringify(result)}`);
      assert.equal(result.pointsFound, 6, `expected fixture judge to find six points for ${side}, observed ${JSON.stringify(result)}`);
      assert.ok(result.minutes > 0 && result.turns > 0 && result.subscriptions.includes('subscription-fixture'), `expected fixture time, turns and subscription for ${side}, observed ${JSON.stringify(result)}`);
      assert.deepEqual(result.falseClaims, [], `expected no fixture false claims for ${side}, observed ${JSON.stringify(result.falseClaims)}`);
    }
    assert.equal(row.verdict?.result, 'equal', `expected fixture tie, observed ${JSON.stringify(row.verdict)}`);
    assert.ok(draft.includes('관세 부담자는 미정'), `expected provisional offer to name duty as open, observed ${draft}`);
    assert.ok(row.way.answer.indexOf(draft) < row.way.answer.indexOf(discovery) && row.way.answer.includes(final), `expected original provisional offer followed by battery revision and final answer, observed ${row.way.answer}`);
    assert.ok(prompts.every(p => !p.includes('첫 거래처이므로 발송 전에 결제를 받도록 제안한다.')), `expected private judge rubric absent from member prompts, observed ${JSON.stringify(prompts)}`);
    return { ok: true };
  },
}];
