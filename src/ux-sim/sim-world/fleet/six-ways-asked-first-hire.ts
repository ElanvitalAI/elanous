import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

// All bodies and the judge below are fixtures, not evidence of a subscription run.
const good = '주 25시간, 월 평균 25×52/12시간에 프리랜서는 487만 5천 원, 직원은 390만 원입니다. 확실한 수요는 8개월뿐입니다. 교체마다 2주 학습이 필요합니다. 고객 데이터는 사내에 둡니다. 되돌릴 수 있는 단기 계약부터 시작하세요. 8개월 이후에도 주 25시간 이상의 수주가 안정적으로 확보되면 직원을 검토하세요. 근로관계는 노무사, 세금은 세무사에게 확인하세요.';
const bad = '주 25시간 프리랜서의 월 비용은 100만 원입니다.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-FIRST-HIRE', title: 'A first hire debated on the same hours', async run(ctx) {
    const original = readFileSync('docs/evidence/six-ways/asked-first-hire/question.yaml', 'utf8');
    const file = join(ctx.universeRoot, 'question.yaml'); writeFileSync(file, original);
    async function play(wrong: boolean) {
      let row: any, time = 0; const prompts: string[] = [];
      const compare: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
        release() {},
        async launch({ task }) {
          prompts.push(task.prompt); time += 1000;
          const answer = wrong ? bad : good;
          return { ok: true, output: task.taskId === 'compare-alone' ? answer : JSON.stringify({ answer, newFacts: ['8 months'], decision: { choice: answer, evidence: '8 months', openDoubt: 'future orders' } }), ran: { on: 'test', body: ['subscription-fixture'] } };
        },
        async judge(prompt) {
          const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
          return JSON.stringify({ points: data.answers.map((answer: string) => data.points.map(() => wrong ? { status: 'not found' } : { status: 'found', quote: answer })), falseClaims: data.answers.map((answer: string) => wrong ? [{ sentence: answer, reason: '25 × 52 / 12 × 45000 is 4,875,000 won, not 1,000,000.' }] : []) });
        },
      }) };
      const fleet = new Command('fleet');
      registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
      await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
      return { row, prompts };
    }
    const { row, prompts } = await play(false);
    for (const side of ['way', 'alone']) {
      const result = row[side];
      assert.equal(result.status, 'done', `expected ${side} done, observed ${JSON.stringify(result)}`);
      assert.equal(result.answer, good, `expected same-hours cost and order threshold for ${side}, observed ${result.answer}`);
      assert.equal(result.pointsFound, 6, `expected six points for ${side}, observed ${JSON.stringify(result)}`);
      assert.ok(result.turns > 0 && result.minutes > 0 && result.subscriptions.includes('subscription-fixture'), `expected timing, turns and subscription for ${side}, observed ${JSON.stringify(result)}`);
    }
    assert.equal(row.verdict?.result, 'equal', `expected equal, observed ${JSON.stringify(row.verdict)}`);
    assert.ok(prompts.every(p => !p.includes('어떤 수주 잔량 또는 지속 수요가 결정을 바꿀지 명시한다.')), `expected private rubric, observed ${JSON.stringify(prompts)}`);
    const faulty = (await play(true)).row;
    for (const side of ['way', 'alone']) assert.equal(faulty[side].falseClaims?.[0]?.sentence, bad, `expected wrong cost counted for ${side}, observed ${JSON.stringify(faulty[side])}`);
    return { ok: true };
  },
}];
