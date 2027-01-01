import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const source = 'docs/evidence/six-ways/asked-new-price-plan/question.yaml';
const stages = ['costs', 'price', 'terms', 'mail'];
const papers = [
  '원가: 4,100원. 60% 마진이면 가격은 10,250원. 최대 5석.',
  '가격표: 월 10,250원, 최대 5석. 9,900원보다 높고 14,900원보다 낮아 원가와 목표 마진을 충족한다.',
  '약관: 월 10,250원, 최대 5석. 이미 시작한 달은 환불하지 않는다. 법률 전문가에게 환불 조항의 적법성을 확인한다.',
  '안내 메일: 월 10,250원, 최대 5석. 이미 시작한 달은 환불하지 않는다.'
];
// Report both locations rather than silently selecting one of two amounts.
function priceConflict(price: string, mail: string): string | null {
  const a = price.match(/10,\d{3}원/)?.[0], b = mail.match(/10,\d{3}원/)?.[0];
  return a && b && a !== b ? `가격표: ${a}; 안내 메일: ${b}` : null;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-NEW-PRICE-PLAN', title: 'A new plan in sequence', async run(ctx) {
    const question = readFileSync(source, 'utf8');
    const file = join(ctx.universeRoot, 'question.yaml'); writeFileSync(file, question);
    const seen: string[] = [], prompts: string[] = []; let now = 0, judgePrompt = '', row: any;
    const ports: ComparePorts = { now: () => now, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() {}, async launch({ task }) {
        now += 1000; prompts.push(task.prompt);
        const index = stages.findIndex(s => task.taskId.includes(`:${s}#`));
        if (index >= 0) {
          for (let prior = 0; prior < index; prior++) assert.ok(task.prompt.includes(papers[prior]!), `expected ${stages[index]} to receive ${stages[prior]} output, observed ${task.prompt}`);
          seen.push(stages[index]!); return { ok: true, output: papers[index]!, ran: { on: 'test', body: ['fictional-subscription'] } }; }
        if (task.taskId === 'compare-alone' || task.taskId === 'one-answer-synthesis') return { ok: true, output: papers.join('\n'), ran: { on: 'test', body: ['fictional-subscription'] } };
        throw new Error(`expected stage, synthesis or alone, observed ${task.taskId}`);
      }, async judge(prompt) {
        judgePrompt = prompt;
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        return JSON.stringify({ points: data.answers.map(() => papers.length && [
          { status: 'found', quote: '60% 마진이면 가격은 10,250원' },
          { status: 'found', quote: '최대 5석' },
          { status: 'found', quote: '이미 시작한 달은 환불하지 않는다' },
          { status: 'found', quote: '10,250원' },
          { status: 'found', quote: '9,900원보다 높고 14,900원보다 낮아' }
        ]), falseClaims: [[], []] });
      }
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.deepEqual(seen, stages, `expected costs, price, terms, mail in order, observed ${JSON.stringify(seen)}`);
    for (const [i, paper] of papers.entries()) assert.ok(paper.includes('10,250원') && paper.includes('5석'), `expected price 10,250원 and 5 seats in ${stages[i]}, observed ${paper}`);
    for (const side of ['way', 'alone']) {
      const result = row?.[side];
      assert.equal(result?.status, 'done', `expected ${side} done, observed ${JSON.stringify(result)}`);
      for (const [i, paper] of papers.entries()) assert.ok(result?.answer.includes(paper), `expected ${side} answer to contain ${stages[i]} paper ${paper}, observed ${result?.answer}`);
      assert.equal(result?.pointsFound, 5, `expected five found points for ${side}, observed ${JSON.stringify(result)}`);
      assert.equal(result?.pointJudgments?.length, 5, `expected five point judgments for ${side}, observed ${JSON.stringify(result)}`);
      assert.ok(result?.minutes > 0 && result?.turns > 0 && result?.subscriptions.includes('fictional-subscription') && Array.isArray(result?.falseClaims), `expected metrics and false claims for ${side}, observed ${JSON.stringify(result)}`);
    }
    assert.equal(row?.verdict?.result, 'equal', `expected equal fictional answers, observed ${JSON.stringify(row?.verdict)}`);
    assert.ok(judgePrompt.includes('가격이 원가와 60%'), `expected rubric at judge, observed ${judgePrompt}`);
    assert.ok(prompts.every(p => !p.includes('가격이 원가와 60%')), `expected private rubric absent from members, observed ${JSON.stringify(prompts)}`);
    const conflict = priceConflict(papers[1]!, '안내 메일: 월 10,500원, 최대 5석.');
    assert.equal(conflict, '가격표: 10,250원; 안내 메일: 10,500원', `expected both conflicting locations and prices, observed ${conflict}`);
    const actual = JSON.parse(readFileSync('docs/evidence/six-ways/asked-new-price-plan/result.json', 'utf8'));
    assert.equal(actual.schema, 'six-ways-compare@1', `expected committed comparison row, observed ${JSON.stringify(actual)}`);
    if (actual.status === 'not measured') assert.ok(actual.reason && actual.verdict === null, `expected honest refusal without verdict, observed ${JSON.stringify(actual)}`);
    return { ok: true };
  }
}];
