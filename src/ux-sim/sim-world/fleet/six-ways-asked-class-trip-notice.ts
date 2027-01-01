import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { parseCompareQuestion } from '../../../kit/union-spec/compare.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../../');
const folder = join(root, 'docs/evidence/six-ways/asked-class-trip-notice');
const question = parseCompareQuestion(readFileSync(join(folder, 'question.yaml'), 'utf8'));
const correct = '날짜와 요일이 맞지 않습니다. 5월 17일과 화요일 중 어느 쪽이 맞나요? 학교 정문 오전 9시 10분. 어린이 18,000원, 형제자매 둘째부터 3,000원 할인. 신청과 납부는 2027년 5월 3일 오후 5시까지. 물병, 도시락, 모자, 운동화, 우비. 약과 복용 방법을 밀봉하여 보호자가 교사에게 직접 전달하며 교사는 복용량을 임의로 바꾸지 않습니다.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-CLASS-TRIP-NOTICE', title: 'A class trip notice checked against the plan', async run(ctx) {
    assert.equal(question.question, '현장 학습 안내문을 계획서대로 써 줘. 날짜, 돈, 준비물이 하나라도 틀리면 안 돼.', `expected teacher question, observed ${question.question}`);
    assert.equal(new Date('2027-05-17T00:00:00Z').getUTCDay(), 1, 'expected Monday for the date, observed another weekday');
    const pieces = ['9시 10분', '18,000원', '둘째부터 3,000원', '2027년 5월 3일 오후 5시', '물병', '도시락', '모자', '운동화', '우비', '밀봉', '직접 전달', '임의로 바꾸지'];
    for (const bad of [correct.replace('18,000원', '19,000원'), correct.replace('우비', '')]) {
      const makerPrompts: string[] = [], checks: string[] = [], verifierPrompts: string[] = [];
      const spec = structuredClone(question.way);
      spec.spec.goal = `Question: ${question.question}\nGiven facts: ${question.facts}\n${spec.spec.goal}`;
      const result = await runUnionDocument(spec, {
        now: Date.now, question: question.question, record() {},
        async check(_check, notice) {
          checks.push(notice);
          const missing = pieces.filter(piece => !notice.includes(piece));
          return missing.length ? { status: 'failed', evidence: `계획과 다르거나 누락: ${missing.join(', ')}` } : { status: 'passed', evidence: '모든 항목을 대조함' };
        },
        async launch(request, _signal, _lifecycle, member) {
          const prompt = request.task.prompt;
          if (member === 'make') {
            makerPrompts.push(prompt);
            return { ok: true, output: makerPrompts.length === 1 ? bad : correct };
          }
          verifierPrompts.push(prompt);
          return { ok: true, output: JSON.stringify({ pass: true }) };
        },
      });
      assert.equal(result.record.endReason, 'done', `expected corrected notice to finish, observed ${JSON.stringify(result.record)}`);
      assert.deepEqual(checks, [bad, correct], `expected check of bad then corrected notice, observed ${JSON.stringify(checks)}`);
      assert.equal(makerPrompts.length, 2, `expected bad notice returned to maker, observed ${makerPrompts.length} maker prompts`);
      assert.ok(makerPrompts[1]!.includes('계획과 다르거나 누락'), `expected failed item in revision prompt, observed ${makerPrompts[1]}`);
      assert.equal(verifierPrompts.length, 1, `expected verifier only after measurement passes, observed ${verifierPrompts.length}`);
      assert.equal(result.final?.answer, correct, `expected corrected notice asking teacher, observed ${JSON.stringify(result.final)}`);
    }
    // A maker that silently chooses a date must be sent back by the verifier.
    const spec = structuredClone(question.way);
    spec.spec.goal = `Question: ${question.question}\nGiven facts: ${question.facts}\n${spec.spec.goal}`;
    const silentlyChosen = correct.replace('날짜와 요일이 맞지 않습니다. 5월 17일과 화요일 중 어느 쪽이 맞나요?', '5월 17일에 갑니다.');
    let made = 0, verified = 0; let revision = '';
    const dateRun = await runUnionDocument(spec, {
      now: Date.now, question: question.question, record() {},
      async check(_check, notice) { const missing = pieces.filter(piece => !notice.includes(piece)); return missing.length ? { status: 'failed', evidence: missing.join(', ') } : { status: 'passed', evidence: 'other items match' }; },
      async launch(request, _signal, _lifecycle, member) {
        if (member === 'make') { made++; if (made === 2) revision = request.task.prompt; return { ok: true, output: made === 1 ? silentlyChosen : correct }; }
        verified++; return { ok: true, output: JSON.stringify(verified === 1 ? { pass: false, check: 'goal', evidence: '날짜와 요일 불일치를 교사에게 물어야 합니다.' } : { pass: true }) };
      },
    });
    assert.equal(made, 2, `expected date ambiguity returned to maker, observed ${made} drafts`);
    assert.equal(verified, 2, `expected verifier to examine both drafts, observed ${verified} checks`);
    assert.ok(revision.includes('날짜와 요일 불일치'), `expected verifier finding in revision, observed ${revision}`);
    assert.equal(dateRun.final?.answer, correct, `expected date question to teacher, observed ${JSON.stringify(dateRun.final)}`);
    // Exercise the shipped comparison door, with only the outside world simulated.
    const file = join(ctx.universeRoot, 'question.yaml');
    writeFileSync(file, readFileSync(join(folder, 'question.yaml')));
    let row: any; const prompts: string[] = [];
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: {
      now: Date.now, random: () => ctx.seed % 2 ? 0.1 : 0.9,
      reserve: async () => ({ release() {}, async launch(request) { prompts.push(request.task.prompt); return { ok: true, output: correct, ran: { on: 'test', body: ['subscription-test'] } }; }, async judge() { throw new Error('unfinished run must not be judged'); } }),
    } });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.equal(row?.status, 'unfinished', `expected unfinished without measurement port, observed ${JSON.stringify(row)}`);
    assert.equal(row?.verdict, null, `expected no verdict without checking, observed ${JSON.stringify(row?.verdict)}`);
    assert.ok(prompts.some(p => p.includes(question.question) && p.includes('18,000원')), `expected teacher question and plan delivered to bodies, observed ${JSON.stringify(prompts)}`);
    const evidence = JSON.parse(readFileSync(join(folder, 'result.json'), 'utf8'));
    assert.equal(evidence.status, 'not measured', `expected recorded unavailable subscription row, observed ${JSON.stringify(evidence)}`);
    assert.equal(evidence.verdict, null, `expected no invented live winner, observed ${JSON.stringify(evidence.verdict)}`);
    ctx.recorder.event('class-trip-notice', { seed: ctx.seed, measuredSimulation: true, liveStatus: evidence.status });
    return { ok: true as const };
  },
}];
