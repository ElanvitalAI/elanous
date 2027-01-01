import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const question = '직원이 12명인데 사무실을 넓혀 옮길까, 그대로 두고 재택을 늘릴까?';
const choice = '현재 사무실을 유지하고 3개월 공유좌석을 시험한다. 현금 7개월치에 되돌릴 수 없는 2년 계약은 위험하다. 이전의 강점은 두 채용 후 14명이 9좌석을 쓰는 혼잡을 줄이는 것이다. 공유좌석 비용은 기존 월세 320만원이며 추가 비용은 확인한다. 매일 출근 희망자는 4명이다. 실제 출근 수요가 9석을 지속적으로 넘으면 이전을 재검토한다. 임대 조건은 변호사에게, 비용과 세금은 세무사에게 묻는다.';
const compromise = '둘 다 조금씩 하자. 이전과 재택을 병행하자.';
const alone = '현재 사무실에 남고 재택을 늘린다.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-MOVE-THE-OFFICE', title: 'An office question debated and compared',
  async run(ctx) {
    try {
      const source = readFileSync(resolve('docs/evidence/six-ways/asked-move-the-office/question.yaml'), 'utf8');
      const file = join(ctx.universeRoot, 'office-question.yaml');
      writeFileSync(file, source);
      const play = async (withoutCost: boolean) => {
        let row: any, time = 0, judgePrompt = '', releases = 0;
        const prompts: string[] = [];
        const compare: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
          release() { releases++; },
          async launch({ task }) {
            prompts.push(task.prompt); time += 1000;
            let output: string;
            if (task.taskId === 'compare-alone') output = alone;
            else if (task.taskId === 'debate-1') output = JSON.stringify({ answer: '양쪽 주장을 듣겠다.', newFacts: ['현금 7개월'] });
            else if (task.taskId === 'debate-2') output = JSON.stringify({ answer: '이전하면 14명이 9좌석을 쓰는 혼잡을 줄인다.', newFacts: ['계획 채용 두 명'] });
            else if (task.taskId === 'debate-3') output = JSON.stringify({ answer: '매일 출근 희망자가 4명이므로 남고 재택을 늘리자.', newFacts: ['매일 출근 4명'] });
            else if (task.taskId === 'debate-4') output = JSON.stringify({ answer: withoutCost ? compromise : choice, newFacts: [], decision: { choice: withoutCost ? compromise : choice, evidence: '현금 7개월과 2년 계약', openDoubt: '출근 수요가 좌석을 넘는지' } });
            else throw new Error(`unexpected task ${task.taskId}`);
            return { ok: true, output, ran: { on: 'test', body: ['fictional-subscription'] }, tokens: 10 };
          },
          async judge(prompt) {
            judgePrompt = prompt;
            const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
            const points = data.answers.map((answer: string) => data.points.map((_: string, i: number) => {
              // The outside judge is fictional: this fixture deliberately marks the costless compromise not found.
              const found = answer === choice && !withoutCost;
              return found ? { status: 'found', quote: answer } : { status: 'not found' };
            }));
            return JSON.stringify({ points, falseClaims: [[], []] });
          },
        }) };
        const fleet = new Command('fleet');
        registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
        await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
        return { row, prompts, judgePrompt, releases };
      };
      const result = await play(false);
      assert.equal(result.row?.status, 'measured', `expected measured comparison, observed ${JSON.stringify(result.row)}`);
      assert.equal(result.row.way.answer, choice, `expected chair decision with runway, contract and opposing reason, observed ${result.row.way.answer}`);
      assert.ok(result.prompts.some(p => p.includes(question)) && result.prompts.some(p => p.includes('14명이 9좌석')) && result.prompts.some(p => p.includes('매일 출근 희망자가 4명')), `expected question and both arguments reaching chair, observed ${JSON.stringify(result.prompts)}`);
      for (const side of ['way', 'alone']) {
        const actual = result.row[side];
        assert.equal(actual.pointJudgments?.length, 5, `expected five judgments for ${side}, observed ${JSON.stringify(actual)}`);
        assert.ok(Array.isArray(actual.falseClaims) && actual.minutes > 0 && actual.turns > 0 && actual.subscriptions.includes('fictional-subscription'), `expected false claims and measured time, turns and subscription for ${side}, observed ${JSON.stringify(actual)}`);
      }
      assert.equal(result.row.verdict?.result, 'better', `expected better in this fictional trial, observed ${JSON.stringify(result.row.verdict)}`);
      assert.ok(result.judgePrompt.includes('절충안') && result.prompts.every(p => !p.includes('절충안을 권하면 원화 비용')), `expected private cost rubric only at judge, observed ${JSON.stringify({ judge: result.judgePrompt, prompts: result.prompts })}`);
      const trap = await play(true);
      assert.equal(trap.row.way.answer, compromise, `expected costless compromise, observed ${trap.row.way.answer}`);
      assert.equal(trap.row.way.pointJudgments?.[3]?.status, 'not found', `expected fictional judge to mark costless compromise not found, observed ${JSON.stringify(trap.row.way.pointJudgments)}`);
      assert.equal(result.releases + trap.releases, 2, `expected two released reservations, observed ${result.releases + trap.releases}`);
      ctx.recorder.event('office-question', { question, verdict: result.row.verdict.result, trap: trap.row.way.pointJudgments[3].status });
      return { ok: true };
    } catch (error) { return simWorldFailure(`expected office debate and judged comparisons; observed ${String(error)}`, 'office comparison scene'); }
  },
}];
