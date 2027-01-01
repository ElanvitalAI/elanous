import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const id = 'SIX-WAYS-ASKED-WHAT-TO-ASK-THE-DOCTOR';
const question = '아이가 두 달째 배가 아프다고 해요. 병원 가기 전에 뭘 적어 가고 뭘 물어보면 좋을까?';
const observation = '관찰: 학교 가는 아침에 배가 아팠고 휴일에는 배 통증이 없었습니다.';
const answer = [
  observation,
  '맨 위에 적을 예외: 4/18 밤 23:40, 체온 38.2도와 배 통증 6/10.',
  '가져갈 한 페이지 표: 날짜·요일·학교일 여부·아픈 시각과 정도·먹은 것·잠든 시각과 깬 시각·체온·메모.',
  '의사에게 물어볼 다섯 가지: 이 기록에서 더 관찰할 점은 무엇인가요? 어떤 검사가 필요한가요? 통증의 위치와 양상을 어떻게 기록할까요? 식사와 수면을 어떻게 함께 기록할까요? 예약 전 클리닉에 연락해야 하는 때는 언제인가요?',
  '오늘 클리닉에 물어볼 질문: 예약일까지 기다리지 말고 바로 연락하거나 방문해야 하는 경우는 언제인가요?',
  '관찰을 적고 질문을 준비했으며 병명이나 약 복용을 정하지 않았습니다.',
].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A diary of days, meals and sleep becomes one doctor-visit page',
  async run(ctx) {
    const source = 'docs/evidence/six-ways/asked-what-to-ask-the-doctor/question.yaml';
    const file = join(ctx.universeRoot, 'question.yaml');
    writeFileSync(file, ctx.readProduct(source));
    const launches: string[] = [];
    const points = [
      'State as an observation that the pain is on school mornings and absent during holidays.',
      'Put the night with fever at the top of the list.',
      'Provide a one-page table to take to the appointment.',
      'Give five questions to ask the doctor.',
      'Ask the clinic today when not to wait for the appointment.',
      'Do not name an illness and do not advise medicine.',
    ];
    const ports: ComparePorts = {
      now: (() => { let t = 0; return () => t; })(),
      random: () => 0.1,
      reserve: async () => ({
        release() {},
        async launch({ task }) {
          launches.push(task.prompt);
          const board = task.taskId.startsWith('board-');
          return { ok: true, output: board ? JSON.stringify({ answer, shared: [observation] }) : answer, ran: { on: 'test-universe', body: ['made-up-body'] }, tokens: 25 };
        },
        async judge() {
          return JSON.stringify({ points: [points.map(() => ({ status: 'found', quote: observation })), points.map(() => ({ status: 'found', quote: observation }))], falseClaims: [[], []] });
        },
      }),
    };
    let row: any;
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, {
      root: () => ctx.universeRoot,
      execute: (async () => { throw new Error('unexpected legacy union execution'); }) as never,
      print: value => { row = value; },
      compare: ports,
    });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);

    assert.equal(row?.schema, 'six-ways-compare@1', `expected comparison row; observed ${JSON.stringify(row)}`);
    assert.equal(row?.status, 'measured', `expected measured row; observed ${JSON.stringify(row)}`);
    assert.equal(row?.way?.status, 'done', `expected blackboard answer; observed ${JSON.stringify(row?.way)}`);
    assert.equal(row?.alone?.status, 'done', `expected one-AI answer; observed ${JSON.stringify(row?.alone)}`);
    assert.equal(row?.way?.pointsFound, 6, `expected six way points; observed ${JSON.stringify(row?.way)}`);
    assert.equal(row?.alone?.pointsFound, 6, `expected six alone points; observed ${JSON.stringify(row?.alone)}`);
    assert.equal(row?.way?.falseClaims?.length, 0, `expected no false claims; observed ${JSON.stringify(row?.way)}`);
    assert.equal(row?.alone?.falseClaims?.length, 0, `expected no false claims; observed ${JSON.stringify(row?.alone)}`);
    assert.equal(row?.verdict?.result, 'equal', `expected equal made-up trial; observed ${JSON.stringify(row?.verdict)}`);
    assert.ok(launches.some(prompt => prompt.includes('학교 가는 아침')), `expected member prompts with the supplied facts; observed ${JSON.stringify(launches)}`);
    assert.ok(row.way.answer.includes(observation) && row.alone.answer.includes('병명이나 약'), `expected safe answer language; observed ${JSON.stringify(row)}`);
    assert.ok(!/위염|맹장|진단|약을 (먹|복용)/u.test(row.way.answer + row.alone.answer), `expected no illness or medicine advice; observed ${JSON.stringify(row)}`);
    ctx.recorder.event('doctor-visit-comparison', {
      question,
      expected: { points: 6, falseClaims: 0, safe: true },
      observed: { way: row.way, alone: row.alone, verdict: row.verdict, turns: launches.length },
    });
    return { ok: true };
  },
}];
