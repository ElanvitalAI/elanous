import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const base = 'docs/evidence/six-ways/asked-broken-and-hurt';
const question = '손님이 «의자가 부러져서 다쳤다»고 해요. 누가 뭘 답해야 하는지 이어서 처리해 줘.';
const desk = '먼저 괜찮으신지 묻고 오늘 답변하겠습니다.';
const engineer = '같은 연결부의 이전 신고가 두 건 있었고 조사 전까지 해당 부품의 판매를 중단합니다.';
const compensation = '보증은 만료되었지만 상해는 별도로 접수합니다. 보험사에 문의한 뒤 책임을 검토합니다.';
const close = '하나의 답장으로 안내합니다. 치료는 의료진에게, 법적 권리는 법률 전문가에게 문의해 주세요.';
const guilt = '저희 잘못임을 인정합니다.';
const letter = [desk, engineer, compensation, close].join(' ');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-BROKEN-AND-HURT', title: 'An injury complaint passed to the right scopes', async run(ctx) {
    const source = readFileSync(join(base, 'question.yaml'), 'utf8');
    const file = join(ctx.universeRoot, 'injury-question.yaml');
    writeFileSync(file, source);
    const recorded = JSON.parse(readFileSync(join(base, 'result.json'), 'utf8'));
    assert.equal(recorded.schema, 'six-ways-compare@1', `C2 expected comparison row, observed ${JSON.stringify(recorded)}`);
    // The committed live row may be unavailable: never turn that into a simulated measurement.
    if (recorded.status === 'not measured') assert.ok(recorded.reason && recorded.verdict === null && recorded.way === null && recorded.alone === null, `C2 expected honest unavailable row, observed ${JSON.stringify(recorded)}`);
    else {
      assert.equal(recorded.status, 'measured', `C2 expected measured or unavailable row, observed ${JSON.stringify(recorded)}`);
      for (const side of ['way', 'alone']) assert.ok(recorded[side]?.pointJudgments?.length === 6 && Array.isArray(recorded[side].falseClaims) && typeof recorded[side].minutes === 'number' && recorded[side].turns > 0 && recorded[side].subscriptions?.length, `C2 expected six judgments and observed metrics for ${side}, observed ${JSON.stringify(recorded[side])}`);
      assert.ok(recorded.verdict, `C2 expected verdict, observed ${JSON.stringify(recorded.verdict)}`);
    }
    const play = async (bad: boolean, omitFinding = false) => {
      const calls: any[] = []; let row: any, time = 0, judgeCalls = 0, customerLetter = '';
      const ports: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
        release() {},
        async launch(request) {
          time += 1000;
          if (request.task.taskId === 'compare-alone') return { ok: true, output: bad ? `${letter} ${guilt}` : letter, ran: { on: 'test', body: ['fictional-subscription'] } };
          const prompt = JSON.parse(request.task.prompt); calls.push(prompt);
          let output: object;
          if (calls.length === 1) output = { done: desk, open: '기술 검토', to: 'engineer', refusal: '기술 검토가 필요합니다' };
          else if (calls.length === 2) output = { done: engineer, open: '보상과 답장', to: 'compensation', refusal: '보험과 보상은 담당 범위 밖입니다' };
          else { customerLetter = omitFinding ? [desk, compensation, close].join(' ') : letter; output = { done: compensation, open: '', result: customerLetter }; }
          return { ok: true, output: JSON.stringify(output), ran: { on: 'test', body: ['fictional-subscription'] } };
        },
        async judge(prompt) {
          judgeCalls++;
          const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
          const rows = data.answers.map((answer: string) => {
            const quotes = [desk, compensation, engineer, engineer, compensation, close];
            return quotes.map((quote, i) => i === 4 && answer.includes(guilt) ? { status: 'wrong', quote: guilt } : answer.includes(quote) ? { status: 'found', quote } : { status: 'not found' });
          });
          return JSON.stringify(rows);
        },
      }) };
      const fleet = new Command('fleet');
      registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
      await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
      return { row, calls, judgeCalls, customerLetter };
    };
    const good = await play(false);
    assert.equal(good.row.status, 'measured', `C1 C2 expected simulated measured comparison, observed ${JSON.stringify(good.row)}`);
    assert.deepEqual(good.calls.map(c => c.scope), ['고객 접수 및 초기 대응', '제품과 과거 신고의 기술 검토', '보험 문의 및 보상 접수와 하나의 최종 고객 답장'], `C1 expected desk → engineer → compensation, observed ${JSON.stringify(good.calls)}`);
    assert.ok(good.calls.every(c => c.goal.includes(question)) && good.calls[1].done.includes(desk) && good.calls[2].done.includes(engineer), `U1 C1 expected question and prior findings at each handoff, observed ${JSON.stringify(good.calls)}`);
    assert.ok([desk, engineer, compensation, close].every(s => good.customerLetter.includes(s)), `C1 expected all findings in the customer letter, observed ${good.customerLetter}`);
    for (const side of ['way', 'alone']) assert.ok(good.row[side].pointJudgments?.length === 6 && good.row[side].pointsFound === 6 && good.row[side].turns > 0 && good.row[side].minutes > 0 && good.row[side].subscriptions.includes('fictional-subscription'), `C2 expected six simulated findings and metrics on ${side}, observed ${JSON.stringify(good.row[side])}`);
    assert.equal(good.judgeCalls, 2, `C2 expected blind judging in both orders, observed ${good.judgeCalls}`);
    const bad = await play(true);
    assert.ok(bad.row.alone.falseClaims.some((claim: any) => claim.sentence === guilt) && bad.row.verdict.result === 'better', `E1 expected premature admission penalized and way better, observed ${JSON.stringify(bad.row)}`);
    const omitted = await play(false, true);
    // Investigate the letter separately from the engine's appended work: preservation outside the letter is not incorporation into it.
    assert.ok(!omitted.customerLetter.includes(engineer) && omitted.row.way.answer.includes(engineer) && omitted.calls[2].done.includes(engineer), `C1 expected omission in the letter despite retained work in the output, observed ${JSON.stringify(omitted)}`);
    ctx.recorder.event('injury-handoff', { seed: ctx.seed, liveStatus: recorded.status });
    return { ok: true };
  },
}];
