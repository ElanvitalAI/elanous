import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { parseCompareQuestion, type ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const folder = resolve(import.meta.dir, '../../../../docs/evidence/six-ways/asked-hiring-step-by-step');
const stages = ['tasks', 'notice', 'interview', 'sheet'];
const papers = [
  '업무: 주문 확인과 발송 준비, 고객 문의 답변, 재고 수량 기록이 우선이다. 반품 접수, 포장재 주문, 상품 사진 정리, 주간 판매 수치 정리, 사무용품 보충, 작업 공간 정돈도 있다.',
  '공고: 주문 확인과 발송 준비, 고객 문의 답변, 재고 수량 기록을 맡습니다. 월 240만~270만원, 월~금 오전 9시부터 오후 6시. 친절함은 상대의 말을 끝까지 듣고 요청을 확인하는 행동입니다.',
  '면접: Q1 주문 확인과 발송 준비에서 오류를 발견하면 어떻게 하겠습니까? Q2 고객 문의를 듣고 요청을 확인하는 방법은 무엇입니까? Q3 재고 수량 기록이 실제와 다르면 어떻게 하겠습니까? 가족, 나이, 신념은 질문하지 않습니다.',
  '평가표: Q1 주문 확인과 발송 준비 오류 대응; Q2 고객 문의 경청과 요청 확인; Q3 재고 수량 기록 불일치 대응. 각 항목을 답변의 구체성으로 평가.'
];
// The fictional sheet is structured here so every row can be checked against both earlier stages.
const links = [
  { row: 'Q1 주문 확인과 발송 준비 오류 대응', question: 'Q1 주문 확인과 발송 준비', task: '주문 확인과 발송 준비' },
  { row: 'Q2 고객 문의 경청과 요청 확인', question: 'Q2 고객 문의', task: '고객 문의 답변' },
  { row: 'Q3 재고 수량 기록 불일치 대응', question: 'Q3 재고 수량 기록', task: '재고 수량 기록' },
];
function unlinked(sheet: string): string[] {
  return sheet.split(';').map(s => s.replace(/^평가표: /, '').trim()).filter(row => !links.some(link => row.includes(link.row) && papers[2]!.includes(link.question) && papers[0]!.includes(link.task)));
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-HIRING-STEP-BY-STEP', title: 'Hiring from tasks to evaluation', async run(ctx) {
    const source = readFileSync(join(folder, 'question.yaml'), 'utf8');
    const q = parseCompareQuestion(source);
    assert.equal(q.question, '사람을 한 명 뽑으려고 해. 할 일 정리, 공고, 면접 질문, 평가표까지 차례로 만들어 줘.', `expected hiring question, observed ${q.question}`);
    assert.equal(q.points.length, 6, `expected six judge points, observed ${q.points.length}`);
    const file = join(ctx.universeRoot, 'question.yaml'); writeFileSync(file, source);
    const seen: string[] = [], prompts: string[] = []; let now = 0, judgePrompt = '', row: any;
    const ports: ComparePorts = { now: () => now, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() {}, async launch({ task }) {
        now += 1000; prompts.push(task.prompt);
        const i = stages.findIndex(s => task.taskId.includes(`:${s}#`));
        if (i >= 0) {
          for (let prior = 0; prior < i; prior++) assert.ok(task.prompt.includes(papers[prior]!), `expected ${stages[i]} to receive ${stages[prior]}, observed ${task.prompt}`);
          seen.push(stages[i]!); return { ok: true, output: papers[i]!, ran: { on: 'test', body: ['fictional-subscription'] } };
        }
        if (task.taskId === 'compare-alone' || task.taskId === 'one-answer-synthesis') return { ok: true, output: papers.join('\n'), ran: { on: 'test', body: ['fictional-subscription'] } };
        throw new Error(`expected stage, synthesis or alone, observed ${task.taskId}`);
      }, async judge(prompt) {
        judgePrompt = prompt;
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        const quotes = ['주문 확인과 발송 준비, 고객 문의 답변, 재고 수량 기록을 맡습니다', 'Q1 주문 확인과 발송 준비', 'Q1 주문 확인과 발송 준비 오류 대응', '월 240만~270만원, 월~금 오전 9시부터 오후 6시', '상대의 말을 끝까지 듣고 요청을 확인하는 행동', '가족, 나이, 신념은 질문하지 않습니다'];
        return JSON.stringify({ points: data.answers.map(() => quotes.map(quote => ({ status: 'found', quote }))), falseClaims: [[], []] });
      }
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.deepEqual(seen, stages, `expected four stages in order, observed ${JSON.stringify(seen)}`);
    for (const side of ['way', 'alone']) {
      const result = row?.[side];
      assert.equal(result?.status, 'done', `expected ${side} done, observed ${JSON.stringify(result)}`);
      for (const paper of papers) assert.ok(result.answer.includes(paper), `expected ${side} answer to retain ${paper}, observed ${result.answer}`);
      assert.equal(result.pointsFound, 6, `expected six fictional points for ${side}, observed ${JSON.stringify(result)}`);
      assert.equal(result.pointJudgments?.length, 6, `expected six judgments, observed ${JSON.stringify(result.pointJudgments)}`);
      assert.ok(result.minutes > 0 && result.turns > 0 && result.subscriptions.includes('fictional-subscription') && Array.isArray(result.falseClaims), `expected metrics for ${side}, observed ${JSON.stringify(result)}`);
    }
    assert.equal(row?.verdict?.result, 'equal', `expected equal fictional answers, observed ${JSON.stringify(row?.verdict)}`);
    assert.ok(q.points.every(p => judgePrompt.includes(p) && prompts.every(prompt => !prompt.includes(p))), `expected rubric only at judge, observed prompts ${JSON.stringify(prompts)} and judge ${judgePrompt}`);
    const sheet = papers[3]!.replace('. 각 항목을 답변의 구체성으로 평가.', '');
    assert.deepEqual(unlinked(sheet), [], `expected every sheet row linked to a question and task, observed ${JSON.stringify(unlinked(sheet))}`);
    assert.deepEqual(unlinked(`${sheet}; 외국어 능력`), ['외국어 능력'], `expected unasked foreign-language criterion to be detected, observed ${JSON.stringify(unlinked(`${sheet}; 외국어 능력`))}`);
    assert.ok(papers[2]!.includes('가족, 나이, 신념은 질문하지 않습니다'), `expected sensitive topics named only for exclusion, observed ${papers[2]}`);
    const actual = JSON.parse(readFileSync(join(folder, 'result.json'), 'utf8'));
    assert.equal(actual.schema, 'six-ways-compare@1', `expected comparison row, observed ${JSON.stringify(actual)}`);
    if (actual.status === 'not measured') assert.ok(actual.reason && actual.verdict === null, `expected unavailable subscription with no invented verdict, observed ${JSON.stringify(actual)}`);
    ctx.recorder.event('hiring-step-by-step', { seed: ctx.seed, simulated: true, liveStatus: actual.status });
    return { ok: true };
  }
}];
