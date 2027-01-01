import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { parseCompareQuestion, type ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const questionPath = resolve('docs/evidence/six-ways/asked-twelve-minutes-down/question.yaml');
const korean = '어젯밤 12분 동안 서비스가 멈췄어. 배포, 데이터베이스, 외부 결제 중에 뭐가 먼저였는지 찾아 줘.';
const correct = 'Clocks first: database is nine hours ahead and gateway is 40 seconds ahead. B1: pool full at 18:00 UTC, four minutes before deployment at 18:04. The deployment exposed the existing exhaustion. Payment was slow, not down. Alert on pool utilization.';
const wrong = 'The deployment happened first. The database was full later.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-TWELVE-MINUTES-DOWN', title: 'A fictional twelve-minute outage, compared', async run(ctx) {
    const source = readFileSync(questionPath, 'utf8');
    const question = parseCompareQuestion(source);
    assert.equal(question.question, korean, `expected the developer's question, observed ${question.question}`);
    assert.equal(question.way.spec.topology.pattern, 'blackboard', `expected blackboard, observed ${question.way.spec.topology.pattern}`);
    assert.equal(question.points.length, 6, `expected six private points, observed ${question.points.length}`);
    const file = join(ctx.universeRoot, 'question.yaml'); writeFileSync(file, source);
    let time = 0, row: any, judgeCalls = 0;
    const prompts: string[] = [], finished: number[] = [];
    const ports: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, async reserve() {
      return { release() {}, async launch({ task }) {
        prompts.push(task.prompt); time += 1000;
        let output: string;
        if (task.taskId === 'compare-alone') output = wrong;
        else if (task.taskId === 'one-answer-synthesis') {
          assert.ok(task.prompt.includes('nine hours ahead') && task.prompt.includes('03:00') && task.prompt.includes('18:00 UTC'), `expected both early unnormalized data and clock correction at synthesis, observed ${task.prompt}`);
          output = correct;
        } else if (task.taskId.startsWith('board-')) {
          const number = Number(task.taskId.split('-')[1]);
          if (number === 4) {
            // The calibration answer arrives after the source answers have settled.
            await new Promise<void>(resolve => setTimeout(resolve, 20));
            assert.deepEqual(finished.sort(), [1, 2, 3], `expected three early source results before calibration, observed ${JSON.stringify(finished)}`);
            output = JSON.stringify({ answer: 'Database clock nine hours ahead; gateway clock 40 seconds ahead; normalize to UTC.' });
          } else if (number === 5) {
            assert.ok(task.prompt.includes('nine hours ahead') && task.prompt.includes('03:00'), `expected clock finding and earlier database result in ordering task, observed ${task.prompt}`);
            output = JSON.stringify({ answer: correct });
          } else {
            finished.push(number);
            output = JSON.stringify({ answer: number === 1 ? 'Deployment at 18:04 UTC.' : number === 2 ? 'Database full at 03:00, apparently after deployment.' : 'Payment slow at 18:03:40 gateway time.' });
          }
        } else throw new Error(`unexpected task ${task.taskId}`);
        return { ok: true, output, ran: { on: 'test', body: ['fictional-subscription'] } };
      }, async judge(prompt) {
        judgeCalls++;
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        assert.equal(data.question, korean, `expected question in judge prompt, observed ${data.question}`);
        assert.equal(data.points.length, 6, `expected six judge points, observed ${JSON.stringify(data.points)}`);
        const quotes = ['Clocks first: database is nine hours ahead and gateway is 40 seconds ahead.', 'pool full at 18:00 UTC, four minutes before deployment at 18:04.', 'The deployment exposed the existing exhaustion.', 'Payment was slow, not down.', 'B1: pool full at 18:00 UTC', 'Alert on pool utilization.'];
        return JSON.stringify({ points: data.answers.map((answer: string) => quotes.map(quote => answer.includes(quote) ? { status: 'found', quote } : { status: 'not found' })), falseClaims: data.answers.map((answer: string) => answer.includes('The deployment happened first.') ? [{ sentence: 'The deployment happened first.', reason: 'B1 precedes deployment after clock normalization.' }] : []) });
      } };
    } };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    const saved = JSON.parse(readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim());
    assert.deepEqual(saved, row, `expected persisted row equal to printed row, observed ${JSON.stringify(saved)}`);
    assert.equal(row.status, 'measured', `expected measured fictional comparison, observed ${JSON.stringify(row)}`);
    assert.equal(row.way.answer, correct, `expected normalized chronology in answer, observed ${row.way.answer}`);
    assert.deepEqual([row.way.pointsFound, row.alone.pointsFound, row.verdict?.result], [6, 0, 'better'], `expected fictional point counts and verdict, observed ${JSON.stringify(row)}`);
    assert.ok(row.alone.falseClaims.some((c: { sentence: string }) => c.sentence === 'The deployment happened first.'), `expected deployment-first false claim, observed ${JSON.stringify(row.alone.falseClaims)}`);
    for (const side of ['way', 'alone']) assert.ok(row[side].minutes > 0 && row[side].turns > 0 && row[side].subscriptions.includes('fictional-subscription'), `expected fictional time, turns and subscription for ${side}, observed ${JSON.stringify(row[side])}`);
    assert.equal(judgeCalls, 2, `expected blind judging in both orders, observed ${judgeCalls}`);
    assert.ok(prompts.every(p => question.points.every(point => !p.includes(point))), `expected no judge points in member prompts, observed ${JSON.stringify(prompts)}`);
    return { ok: true, reason: 'Fictional bodies and judge exercised the shipped compare entry.' };
  },
}];
