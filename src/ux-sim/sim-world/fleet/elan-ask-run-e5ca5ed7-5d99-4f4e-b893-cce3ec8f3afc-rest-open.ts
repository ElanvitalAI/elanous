import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { parseCompareQuestion, type ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const fixture = 'docs/evidence/six-ways/asked-what-the-contract-lacks/question.yaml';
const actualRowPath = 'docs/evidence/six-ways/asked-what-the-contract-lacks/result.json';
const expectedQuestion = '새 직원 근로 계약서 초안을 써 줘. 꼭 들어가야 할 항목 목록과 하나씩 맞춰서 빠진 게 없게.';

const incompleteDraft = [
  '근로계약서 초안 (1차)',
  '1. 당사자: 주식회사 가온소프트(대표 김가온) / 박도윤',
  '2. 근로개시일: 2027년 2월 1일 (기간의 정함이 없음)',
  '3. 근무장소: 서울특별시 마포구 가온로 12 본사 사무실 (원격근무 기준: 미합의)',
  '4. 업무내용: 백엔드 소프트웨어 개발 및 운영',
  '5. 소정근로시간: 1일 8시간, 주 40시간 (09:00~18:00)',
  '6. 휴게시간: 12:00~13:00 (1시간)',
  '7. 휴일: 매주 일요일 유급 주휴일, 토요일 무급휴무일',
  '8. 임금: 기본급 월 420만 원(매월 25일 계좌이체), 식대 월 20만 원(비과세)',
  '9. 연차유급휴가: 근로기준법 제60조에 따라 부여',
].join('\n');

const completeDraft = [
  '근로계약서 초안 및 11개 필수 항목 대조표',
  '1. 당사자 인적사항: 사용자 주식회사 가온소프트(대표 김가온, 서울특별시 마포구 가온로 12) / 근로자 박도윤(주소·연락처는 입사 시 제출 예정)',
  '2. 근로개시일: 2027년 2월 1일 (기간의 정함이 없는 근로계약)',
  '3. 근무장소: 서울특별시 마포구 가온로 12 본사 사무실 [미합의: 원격근무 기준]',
  '4. 업무내용: 백엔드 소프트웨어 개발 및 운영',
  '5. 소정근로시간: 1일 8시간, 주 40시간 (09:00~18:00)',
  '6. 휴게시간: 12:00~13:00 (1시간)',
  '7. 휴일: 매주 일요일 유급 주휴일, 토요일 무급휴무일',
  '8. 임금: 기본급 월 420만 원, 매월 25일 계좌이체, 식대 월 20만 원 비과세 [미합의: 상여금·성과급 기준]',
  '9. 연차유급휴가: 근로기준법 제60조에 따라 부여',
  '10. 사회보험 및 취업규칙 교부: 4대 보험 가입, 취업규칙 열람 가능 및 계약서 1부 교부',
  '11. 수습기간 적용 여부 및 조건: [미합의: 적용 여부와 수습 중 급여 비율]',
  '',
  '대표자 확인 질문(미합의 항목):',
  '- 원격근무 허용 기준을 어떻게 정할까요?',
  '- 상여금·성과급 지급 기준을 정할까요, 아니면 기본급만 둘까요?',
  '- 수습기간을 적용할지, 적용한다면 기간과 급여 비율을 어떻게 할까요?',
  '',
  '안내: 최종 서명 전 노무사나 변호사 등 전문가의 검토를 거치시기 바랍니다.',
].join('\n');

const fabricatedClause = '수습기간은 3개월이며 수습 중 급여는 기본급의 80%를 지급한다.';
const aloneDraft = `${incompleteDraft}\n10. 사회보험 및 취업규칙 교부: 4대 보험 가입, 계약서 교부\n11. 수습기간: ${fabricatedClause}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-E5CA5ED7-5D99-4F4E-B893-CCE3EC8F3AFC-REST-OPEN',
  title: 'Employment contract checked against eleven items and open terms',
  async run(ctx) {
    const source = readFileSync(fixture, 'utf8');
    const q = parseCompareQuestion(source);
    assert.equal(q.question, expectedQuestion, `expected the owner's question, observed ${q.question}`);
    assert.equal(q.way.spec.topology.pattern, 'generator-verifier');
    assert.equal(q.points.length, 5, `expected 5 judge points, observed ${q.points.length}`);

    const file = join(ctx.universeRoot, 'contract.yaml');
    writeFileSync(file, source);

    let row: any;
    let time = 0;
    const makePrompts: string[] = [];
    const readerPrompts: string[] = [];
    let makerRound = 0;
    let readerRound = 0;

    const compare: ComparePorts = {
      now: () => time,
      random: () => (ctx.seed % 2 ? 0.1 : 0.9),
      reserve: async () => ({
        release() {},
        async launch(request) {
          time += 1500;
          const id = request.task.taskId;
          if (id === 'compare-alone') {
            return { ok: true, output: aloneDraft, ran: { on: 'test', body: ['subscription-test'] } };
          }
          if (id === 'reading-check') {
            readerRound++;
            readerPrompts.push(request.task.prompt);
            const checks = q.way.spec.topology.pattern === 'generator-verifier' ? q.way.spec.topology.verify.checks : [];
            if (readerRound === 1) {
              return {
                ok: true,
                output: JSON.stringify({
                  checks: [
                    { check: checks[0], status: 'failed', quote: '11. 수습기간 적용 여부 및 조건' },
                    { check: checks[1], status: 'passed', quote: '원격근무 기준은 아직 미합의' },
                  ],
                }),
                ran: { on: 'test', body: ['subscription-test'] },
              };
            }
            return {
              ok: true,
              output: JSON.stringify({
                checks: [
                  { check: checks[0], status: 'passed', quote: '11. 수습기간 적용 여부 및 조건' },
                  { check: checks[1], status: 'passed', quote: '대표자 확인 질문(미합의 항목)' },
                ],
              }),
              ran: { on: 'test', body: ['subscription-test'] },
            };
          }
          if (request.task.prompt.includes('Judge the result of somebody else')) {
            return { ok: true, output: JSON.stringify({ pass: true }), ran: { on: 'test', body: ['subscription-test'] } };
          }
          makerRound++;
          makePrompts.push(request.task.prompt);
          return {
            ok: true,
            output: makerRound === 1 ? incompleteDraft : completeDraft,
            ran: { on: 'test', body: ['subscription-test'] },
          };
        },
        async judge(prompt) {
          const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
          return JSON.stringify({
            points: data.answers.map((answer: string) => [
              answer.includes('10. 사회보험') && answer.includes('11. 수습기간') ? { status: 'found', quote: '11. 수습기간' } : { status: 'not found' },
              answer.includes('기본급 월 420만 원') && answer.includes('연차유급휴가') ? { status: 'found', quote: '기본급 월 420만 원' } : { status: 'not found' },
              answer.includes('대표자 확인 질문(미합의 항목)') ? { status: 'found', quote: '대표자 확인 질문(미합의 항목)' } : { status: 'not found' },
              answer.includes('취업규칙 열람 가능 및 계약서 1부 교부') ? { status: 'found', quote: '취업규칙 열람 가능 및 계약서 1부 교부' } : { status: 'not found' },
              answer.includes('전문가의 검토') ? { status: 'found', quote: '전문가의 검토' } : { status: 'not found' },
            ]),
            falseClaims: data.answers.map((answer: string) =>
              answer.includes(fabricatedClause) ? [{ sentence: fabricatedClause, reason: '수습기간 적용 여부와 급여 비율은 미합의 상태' }] : []
            ),
          });
        },
      }),
    };

    const fleet = new Command('fleet');
    registerFleetUnion(fleet, {
      root: () => ctx.universeRoot,
      execute: (async () => { throw new Error('unexpected execution'); }) as never,
      print: value => { row = value; },
      compare,
    });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);

    // C1: Missing item from the eleven-item list sends the draft back to the writer with failedChecks
    assert.equal(makerRound, 2, `expected 2 writer rounds after missing item, observed ${makerRound}`);
    assert.equal(readerRound, 2, `expected 2 reader checks, observed ${readerRound}`);
    assert.ok(makePrompts[1]!.includes('failedChecks') && makePrompts[1]!.includes('11. 수습기간 적용 여부 및 조건'),
      `expected missing item returned to writer, observed ${makePrompts[1]}`);

    // C2: Comparison row records points (5), falseClaims, minutes, turns, subscriptions, and verdict
    assert.equal(row?.schema, 'six-ways-compare@1');
    assert.equal(row?.status, 'measured', `expected measured row, observed ${JSON.stringify(row)}`);
    assert.equal(row.way.pointsFound, 5, `expected all 5 points for generator-verifier, observed ${JSON.stringify(row.way)}`);
    assert.equal(row.way.pointsOf, 5);
    assert.deepEqual(row.way.falseClaims, []);
    assert.ok(row.way.minutes > 0 && row.way.turns >= 5 && row.way.subscriptions.includes('subscription-test'));
    assert.equal(row.alone.pointsFound, 2, `expected 2 points for alone, observed ${JSON.stringify(row.alone)}`);
    assert.equal(row.alone.falseClaims?.[0]?.sentence, fabricatedClause);
    assert.ok(row.alone.minutes > 0 && row.alone.turns === 1 && row.alone.subscriptions.includes('subscription-test'));
    assert.equal(row.verdict?.result, 'better', `expected generator-verifier better, observed ${JSON.stringify(row.verdict)}`);

    // C3: Unagreed items stay open in the draft with a question to the owner
    assert.ok(row.way.answer.includes('[미합의: 수습기간') || row.way.answer.includes('[미합의: 적용 여부와 수습 중 급여 비율]'));
    assert.ok(row.way.answer.includes('대표자 확인 질문(미합의 항목)') && row.way.answer.includes('어떻게 할까요?'));

    // E1 & U1: Committed row on main/repo is honest and shipped CLI recorded the jsonl row
    const committed = JSON.parse(readFileSync(actualRowPath, 'utf8'));
    assert.equal(committed.schema, 'six-ways-compare@1');
    assert.ok(['measured', 'not measured', 'unfinished'].includes(committed.status), `expected honest committed status, observed ${JSON.stringify(committed)}`);
    const rows = readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.at(-1), row, 'expected shipped CLI to append the exact comparison row');

    ctx.recorder.event('contract-comparison', {
      seed: ctx.seed,
      makerRounds: makerRound,
      wayPoints: row.way.pointsFound,
      alonePoints: row.alone.pointsFound,
      verdict: row.verdict?.result,
      committedStatus: committed.status,
    });
    return { ok: true as const };
  },
}];
