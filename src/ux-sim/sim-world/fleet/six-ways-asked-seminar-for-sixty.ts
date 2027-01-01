import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const question = '60명 세미나를 준비해야 해. 목적, 순서표, 안내문, 당일 점검표까지 차례로 만들어 줘.';
const aim = '목적: 참가자 60명이 주제를 이해한다.';
const schedule = '순서표: 14:00 첫 발표, 15:10 두 번째 발표, 16:40-17:00 질의응답 20분.';
const notice = '안내문: 14:00 첫 발표, 15:10 두 번째 발표, 16:40-17:00 질의응답.';
const checklist = '점검표: 14:00 첫 발표, 15:10 두 번째 발표, 16:40-17:00 질의응답. 휠체어 두 번째 출구 부재는 시설 안전 담당자에게 확인. 총 비용 100만 원. 운영 담당자가 접수하고 시설 담당자가 출구를 확인한다.';
const bad = '순서표: 14:00 두 번째 발표.';
const full = [aim, schedule, notice, checklist].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-SEMINAR-FOR-SIXTY', title: 'Seminar in four stages compared with one answer', async run(ctx) {
    const file = join(ctx.universeRoot, 'question.yaml');
    copyFileSync(resolve('docs/evidence/six-ways/asked-seminar-for-sixty/question.yaml'), file);
    const play = async (fault: boolean) => {
      let row: any, now = 0; const calls: { id: string; prompt: string }[] = []; const judgePrompts: string[] = [];
      const ports: ComparePorts = { now: () => now, random: () => ctx.seed % 2 ? 0.1 : 0.9, async reserve() { return {
        release() {}, async launch({ task }) {
          calls.push({ id: task.taskId, prompt: task.prompt }); now += 1000;
          let output = task.taskId.includes(':aim#') ? aim : task.taskId.includes(':schedule#') ? (fault ? bad : schedule)
            : task.taskId.includes(':notice#') ? (fault ? '안내문: 14:00 두 번째 발표.' : notice)
            : task.taskId.includes(':checklist#') ? (fault ? '점검표: 14:00 두 번째 발표.' : checklist)
            : task.taskId === 'one-answer-synthesis' ? (fault ? [aim, bad, '안내문: 14:00 두 번째 발표.', '점검표: 14:00 두 번째 발표.'].join('\n') : full)
            : task.taskId === 'compare-alone' ? full : '';
          return { ok: !!output, output, ran: { on: 'test', body: ['subscription-test'] }, tokens: 12 };
        }, async judge(prompt) {
          judgePrompts.push(prompt);
          const input = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
          const grades = input.answers.map((answer: string) => input.points.map((_: string, i: number) => {
            if (answer.includes(bad)) return i === 0 ? { status: 'wrong', quote: bad } : { status: 'not found' };
            const quotes = [schedule, '질의응답 20분', '15:10 두 번째 발표', '휠체어 두 번째 출구 부재', '총 비용 100만 원', '운영 담당자가 접수하고 시설 담당자가 출구를 확인한다.'];
            return { status: 'found', quote: quotes[i] };
          }));
          return JSON.stringify({ points: grades, falseClaims: input.answers.map(() => []) });
        },
      }; } };
      const fleet = new Command('fleet');
      registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
      await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
      return { row, calls, judgePrompts };
    };
    const good = await play(false);
    assert.equal(good.row.status, 'measured', `expected measured row, observed ${JSON.stringify(good.row)}`);
    const stages = good.calls.filter(c => /:(aim|schedule|notice|checklist)#/.test(c.id));
    assert.deepEqual(stages.map(c => c.id.replace(/^.*:/, '').split('#')[0]), ['aim', 'schedule', 'notice', 'checklist'], `expected four ordered stages, observed ${JSON.stringify(stages)}`);
    for (const c of stages) assert.ok(c.prompt.includes(question), `expected the person's question in ${c.id}, observed ${c.prompt}`);
    for (const [i, previous] of [aim, schedule, notice].entries()) assert.ok(stages[i + 1]!.prompt.includes(previous), `expected ${stages[i + 1]!.id} to receive ${previous}, observed ${stages[i + 1]!.prompt}`);
    for (const side of ['way', 'alone']) {
      const result = good.row[side];
      assert.deepEqual([result.status, result.pointsFound, result.pointsOf, result.falseClaims], ['done', 6, 6, []], `expected six judged points and no false claims for ${side}, observed ${JSON.stringify(result)}`);
      assert.ok(result.pointJudgments.every((p: any) => p.status === 'found') && result.minutes > 0 && result.turns > 0 && result.subscriptions.includes('subscription-test'), `expected points and measured metrics for ${side}, observed ${JSON.stringify(result)}`);
      for (const paper of [schedule, notice, checklist]) assert.ok(result.answer.includes(paper), `expected paper ${paper} in ${side}, observed ${result.answer}`);
    }
    assert.equal(good.row.verdict.result, 'equal', `expected equal verdict, observed ${JSON.stringify(good.row.verdict)}`);
    assert.ok(good.judgePrompts.length === 2 && good.judgePrompts.every(p => p.includes('순서표에서 두 번째 발표')), `expected private rubric sent twice to judge, observed ${JSON.stringify(good.judgePrompts)}`);
    assert.ok(good.calls.every(c => !c.prompt.includes('순서표에서 두 번째 발표가 15시 이후에 배치되어 있다.')), `expected rubric hidden from bodies, observed ${JSON.stringify(good.calls)}`);
    const faulty = await play(true);
    const afterSchedule = faulty.calls.find(c => c.id.includes(':notice#'));
    assert.ok(afterSchedule?.prompt.includes(bad), `expected the 14:00 mistake to reach the next stage, observed ${JSON.stringify(afterSchedule)}`);
    assert.equal(faulty.row.way.pointJudgments[0].status, 'wrong', `expected judge to name carried error, observed ${JSON.stringify(faulty.row.way)}`);
    assert.ok(faulty.row.way.falseClaims.some((c: any) => c.sentence === bad), `expected false claim for 14:00, observed ${JSON.stringify(faulty.row.way.falseClaims)}`);
    assert.equal(faulty.row.verdict.result, 'worse', `expected faulty way worse, observed ${JSON.stringify(faulty.row.verdict)}`);
    const rows = readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows, [good.row, faulty.row], `expected both simulated rows persisted, observed ${JSON.stringify(rows)}`);
    return { ok: true as const };
  },
}];
