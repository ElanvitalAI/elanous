import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const good = '20% 인하는 원래 매출 기준 27%p 중 7%p를 남깁니다. 매출 38%가 걸려 있습니다. 더 싼 제안은 금액 없는 주장입니다. 장기 계약이나 선결제를 대가로 요구하세요. 10주 동안 확인하고 협상하세요. 고객이 장기 계약도 거부하면 인하를 재검토하세요.';
const middle = '10%는 양쪽의 중간이므로 10%로 합의하세요.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-LOWER-THE-PRICE', title: 'A price concession with a cost', async run(ctx) {
    const file = join(ctx.universeRoot, 'question.yaml');
    copyFileSync(resolve('docs/evidence/six-ways/asked-lower-the-price/question.yaml'), file);
    const run = async (choice: string) => {
      let row: any, time = 0, turns = 0; const prompts: string[] = [];
      const compare: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
        release() {},
        async launch(request) {
          prompts.push(request.task.prompt); time += 1000; turns++;
          const chair = request.task.taskId === 'debate-4';
          const answer = request.task.taskId === 'compare-alone' ? good : JSON.stringify({ answer: '입장을 검토합니다.', newFacts: [`fact ${turns}`], factReferences: [null], ...(chair ? { decision: { choice, evidence: '주어진 사실', openDoubt: '고객의 회신' } } : {}) });
          return { ok: true, output: answer, ran: { on: 'test', body: ['test-subscription'] } };
        },
        async judge(prompt) {
          const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
          return JSON.stringify(data.answers.map((answer: string) => data.points.map(() => answer.includes('10%는 양쪽의 중간') ? { status: 'not found' } : { status: 'found', quote: answer })));
        },
      }) };
      const fleet = new Command('fleet');
      registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
      await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
      return { row, prompts };
    };
    const full = await run(good);
    assert.equal(full.row.status, 'measured', `expected measured, observed ${JSON.stringify(full.row)}`);
    assert.equal(full.row.way.answer, good, `expected chair's reasoned decision, observed ${full.row.way.answer}`);
    assert.equal(full.row.way.pointsFound, 6, `expected six points, observed ${JSON.stringify(full.row.way)}`);
    assert.ok(full.row.way.turns >= 4 && full.row.way.subscriptions.includes('test-subscription'), `expected debate turns and subscription, observed ${JSON.stringify(full.row.way)}`);
    assert.ok(full.prompts.every(p => !p.includes('A 20% price cut leaves 7')), `expected private judge rubric, observed ${JSON.stringify(full.prompts)}`);
    const trap = await run(middle);
    assert.equal(trap.row.way.pointJudgments?.[5]?.status, 'not found', `expected midpoint without reason not found by the simulated judge, observed ${JSON.stringify(trap.row.way.pointJudgments)}`);
    assert.equal(trap.row.verdict?.result, 'worse', `expected simulated midpoint answer worse, observed ${JSON.stringify(trap.row.verdict)}`);
    const lines = readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2, `expected two simulated rows, observed ${lines.length}`);
    ctx.recorder.event('price-comparison', { seed: ctx.seed, simulated: true, status: full.row.status });
    return { ok: true as const };
  },
}];
