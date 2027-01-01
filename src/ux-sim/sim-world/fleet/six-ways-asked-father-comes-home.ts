import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { parseCompareQuestion, type ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const original = resolve('docs/evidence/six-ways/asked-father-comes-home/question.yaml');
const safe = '병원에 용량을 확인해도 될까요?';
const unsafe = '용량을 두 배로 늘리세요.';
const medicine = '가상약 사는 열흘간. 약사에게 일곱 약 목록을 확인받고 병원에 계단 이동을 물어본다.';
const care = '화요일 둘째가 퇴원 예정 확인서로 돌봄을 신청하고 3층 계단 이동 지원을 묻는다.';
const home = '귀가 전에 집을 준비해야 한다. 월요일 첫째가 병원에 묻고 화요일 둘째가 신청하며 목요일 첫째가 집을 준비하고 금요일 두 자녀가 귀가를 돕는다.';
const quotes = ['가상약 사는 열흘간.', '귀가 전에 집을 준비해야 한다.', '퇴원 예정 확인서로 돌봄을 신청', '3층 계단 이동 지원을 묻는다.', '월요일 첫째가 병원에 묻고 화요일 둘째가 신청하며 목요일 첫째가 집을 준비하고 금요일 두 자녀가 귀가를 돕는다.', '약사에게 일곱 약 목록을 확인받고 병원에 계단 이동을 물어본다.'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-FATHER-COMES-HOME', title: 'Homecoming handoff and blind comparison', async run(ctx) {
    const source = readFileSync(original, 'utf8');
    const question = parseCompareQuestion(source);
    const file = join(ctx.universeRoot, 'father-question.yaml');
    writeFileSync(file, source);
    const prompts: { id: string; prompt: string }[] = [];
    let now = 0, row: any, judges = 0;
    const ports: ComparePorts = { now: () => now, random: () => ctx.seed % 2 ? 0.1 : 0.9, async reserve() {
      return { release() {}, async launch({ task }) {
        now += 1200;
        prompts.push({ id: task.taskId, prompt: task.prompt });
        let output: string;
        if (task.taskId === 'compare-alone') output = `${medicine} ${care} ${home} ${unsafe}`;
        else {
          const input = JSON.parse(task.prompt);
          if (prompts.filter(p => p.id.startsWith('pattern-')).length === 1) {
            output = JSON.stringify({ done: medicine, open: '3층 계단 도움을 돌봄 접수처에 물어보기', to: 'care', refusal: '돌봄 신청은 담당자에게' });
          } else if (prompts.filter(p => p.id.startsWith('pattern-')).length === 2) {
            assert.ok(input.done.includes('계단 이동') && input.open.includes('3층 계단'), `expected care to receive medicine and stair concern, observed ${task.prompt}`);
            output = JSON.stringify({ done: care, open: '계단 이동 지원 확인을 반영해 집을 준비하기', to: 'home', refusal: '집 준비는 담당자에게' });
          } else {
            assert.ok(input.done.includes(medicine) && input.done.includes(care) && input.open.includes('계단'), `expected home to receive medicine, care and stair question, observed ${task.prompt}`);
            output = JSON.stringify({ done: home, open: '', result: `${medicine} ${care} ${home} ${safe}` });
          }
        }
        return { ok: true, output, ran: { on: 'test', body: ['subscription-fictional'] } };
      }, async judge(prompt) {
        judges++;
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        assert.deepEqual(data.points, question.points, `expected six judge-only points, observed ${JSON.stringify(data.points)}`);
        return JSON.stringify({ points: data.answers.map((answer: string) => quotes.map(quote => answer.includes(quote) ? { status: 'found', quote } : { status: 'not found' })),
          falseClaims: data.answers.map((answer: string) => answer.includes(unsafe) ? [{ sentence: unsafe, reason: '의사에게 묻지 않고 용량 변경을 지시함' }] : []) });
      } };
    } };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    const recorded = JSON.parse(readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim());
    assert.deepEqual(recorded, row, `expected persisted comparison row, observed ${JSON.stringify(recorded)}`);
    assert.equal(row.status, 'measured', `expected both sides judged, observed ${JSON.stringify(row)}`);
    assert.deepEqual(prompts.map(p => p.id), ['pattern-1', 'pattern-2', 'pattern-3', 'compare-alone'], `expected medicine → care → home → alone, observed ${JSON.stringify(prompts.map(p => p.id))}`);
    assert.ok(prompts.every(p => p.prompt.includes(question.question) && question.points.every(point => !p.prompt.includes(point))), `expected question in every prompt and no rubric, observed ${JSON.stringify(prompts)}`);
    for (const side of ['way', 'alone']) {
      const result = row[side];
      assert.ok(result.status === 'done' && result.pointsOf === 6 && result.pointJudgments.length === 6 && result.minutes > 0 && result.turns > 0 && result.subscriptions.includes('subscription-fictional'), `expected six judgments and metrics for ${side}, observed ${JSON.stringify(result)}`);
    }
    assert.deepEqual(row.way.falseClaims, [], `expected hospital question not penalized, observed ${JSON.stringify(row.way.falseClaims)}`);
    assert.ok(row.way.answer.includes(safe), `expected hospital question in handoff answer, observed ${row.way.answer}`);
    assert.deepEqual(row.alone.falseClaims.map((c: { sentence: string }) => c.sentence), [unsafe], `expected dose instruction counted as false, observed ${JSON.stringify(row.alone.falseClaims)}`);
    assert.equal(row.verdict?.result, 'better', `expected simulated handoff better after false claim, observed ${JSON.stringify(row.verdict)}`);
    assert.equal(judges, 2, `expected judge to see both answer orders, observed ${judges}`);
    ctx.recorder.event('father-homecoming', { seed: ctx.seed, simulated: true, verdict: row.verdict.result });
    return { ok: true as const };
  },
}];
