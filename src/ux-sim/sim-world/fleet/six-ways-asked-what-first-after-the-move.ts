import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-WHAT-FIRST-AFTER-THE-MOVE', title: 'Moving: school sends the address dependency back', async run(ctx) {
    const folder = resolve('docs/evidence/six-ways/asked-what-first-after-the-move');
    const file = join(ctx.universeRoot, 'move.yaml');
    const question = readFileSync(join(folder, 'question.yaml'), 'utf8');
    writeFileSync(file, question);
    const real = JSON.parse(readFileSync(join(folder, 'result.json'), 'utf8'));
    assert.equal(real.schema, 'six-ways-compare@1', `expected actual comparison row, observed ${JSON.stringify(real)}`);
    let row: any, time = 0; const seen: any[] = [];
    const answers = [
      { done: '주소 업무를 확인한다.', open: '학교에 필요한 서류 확인', to: 'school', refusal: '학교 서류는 학교 담당' },
      { done: '학교는 새 주소 증명서가 필요하다.', open: '증명서를 먼저 확보하고 순서를 수정', to: 'office', refusal: '주소 증명은 주민센터 담당' },
      { done: '지연이 평일 9시부터 18시 사이 전입신고와 증명서를 먼저 처리한다.', open: '인터넷과 보험 확인', to: 'contracts', refusal: '계약은 계약 담당' },
      { done: '인터넷 이전과 4개월 남은 계약 해지를 비교하고 자동차보험과 주택보험 주소를 변경한다.', open: '', result: '먼저 지연이 평일 업무 시간에 전입신고와 주소 증명서를 처리하고 다음에 학교에 제출한다. 인터넷 이전 또는 해지를 비교하고 두 보험 주소를 바꾼다.' },
    ];
    const alone = '민수가 토요일 20시에 주민센터에 방문한다.';
    const ports: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() {}, async launch(request) {
        time += 1000;
        if (request.task.taskId === 'compare-alone') return { ok: true, output: alone, ran: { on: 'test', body: ['fictional-subscription'] } };
        const prompt = JSON.parse(request.task.prompt); seen.push(prompt);
        return { ok: true, output: JSON.stringify(answers[seen.length - 1]), ran: { on: 'test', body: ['fictional-subscription'] } };
      },
      async judge(prompt) {
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        return JSON.stringify({ points: data.answers.map((answer: string) => data.points.map((_: string, i: number) => i === 0 && answer.includes('먼저 지연이') ? { status: 'found', quote: '먼저 지연이' } : { status: 'not found' })), falseClaims: data.answers.map((answer: string) => answer.includes(alone) ? [{ sentence: alone, reason: '토요일 20시는 평일 9–18시 업무 시간 밖' }] : []) });
      },
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.equal(seen.length, 4, `expected office → school → office → contracts, observed ${JSON.stringify(seen)}`);
    assert.ok(seen[2].done.includes('학교는 새 주소 증명서가 필요하다'), `expected school dependency returned to office, observed ${JSON.stringify(seen[2])}`);
    assert.ok(row.way.answer.indexOf('전입신고') < row.way.answer.indexOf('학교에 제출'), `expected office before school, observed ${row.way.answer}`);
    assert.equal(row.alone.falseClaims?.[0]?.sentence, alone, `expected out-of-hours visit counted false, observed ${JSON.stringify(row.alone.falseClaims)}`);
    assert.equal(row.way.pointJudgments?.length, 6, `expected six point judgments, observed ${JSON.stringify(row.way)}`);
    assert.equal(row.verdict?.result, 'better', `expected fictional way better, observed ${JSON.stringify(row.verdict)}`);
    ctx.recorder.event('move-comparison', { fictional: true, actualStatus: real.status, seed: ctx.seed });
    return { ok: true as const };
  },
}];
