import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const source = resolve('docs/evidence/six-ways/asked-price-rise-letter');
const letter = '가람 기존 10,000원 새 12,000원. 나래 기존 20,000원 새 24,000원. 다온 기존 30,000원 새 30,000원 변동 없음. 2027년 4월 1일 시행. 연간 선결제 기간이 끝날 때까지 기존 요금을 적용하고 다음 갱신부터 새 요금을 적용합니다. 2027년 3월 31일까지 해지할 수 있습니다.';
const faults: [string, string, string][] = [
  ['가람 기존 10,000원', '가람 기존 11,000원', '가람 기존 가격'],
  ['새 12,000원', '새 13,000원', '가람 새 가격'],
  ['나래 기존 20,000원', '나래 기존 21,000원', '나래 기존 가격'],
  ['새 24,000원', '새 25,000원', '나래 새 가격'],
  ['다온 기존 30,000원', '다온 기존 31,000원', '다온 기존 가격'],
  ['새 30,000원', '새 32,000원', '다온 새 가격'],
  ['2027년 4월 1일', '2027년 4월 2일', '시행일'],
  ['2027년 3월 31일', '2027년 3월 30일', '해지 기한'],
  ['해지할 수 있습니다.', '해지할 수 있습니다. 앞으로 더 이상 가격을 올리지 않습니다.', '근거 없는 약속'],
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-PRICE-RISE-LETTER',
  title: '가격 인상 안내문을 정리표와 대조한다',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'question.yaml');
    writeFileSync(file, readFileSync(join(source, 'question.yaml')));
    for (const [from, to, label] of faults) {
      const wrong = letter.replace(from, to);
      assert.notEqual(wrong, letter, `Expected a changed ${label}, observed unchanged letter`);
      let writes = 0, verifies = 0, revisedFromFeedback = false, row: any;
      const compare: ComparePorts = {
        now: Date.now, random: () => ctx.seed % 2 ? 0.1 : 0.9,
        reserve: async () => ({
          release() {},
          async launch(request) {
            const prompt = request.task.prompt;
            let answer: string;
            if (request.task.taskId === 'compare-alone') answer = letter;
            else {
              const body = JSON.parse(prompt);
              if (body.role) {
                verifies++;
                answer = JSON.stringify(body.result === wrong
                  ? { pass: false, check: 'goal', evidence: `${label}: ${to}` }
                  : { pass: true });
              } else {
                writes++;
                if (writes > 1) revisedFromFeedback = Array.isArray(body.failedChecks) && body.failedChecks.length > 0;
                answer = writes === 1 ? wrong : letter;
              }
            }
            return { ok: true, output: answer, ran: { on: 'test', body: ['subscription-test'] } };
          },
          async judge() { throw new Error('judge must not replace the verification'); },
        }),
      };
      const fleet = new Command('fleet');
      registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
      await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
      assert.ok(verifies >= 1 && writes >= 2 && revisedFromFeedback, `Expected ${label} rejected and sent back to the writer, observed ${JSON.stringify({ verifies, writes, revisedFromFeedback, row })}`);
      assert.equal(row.way.answer, letter, `Expected a corrected letter for ${label}, observed ${JSON.stringify(row.way)}`);
    }
    let measured: any;
    try { measured = JSON.parse(readFileSync(join(source, 'result.json'), 'utf8')); }
    catch (error) { throw new Error(`Expected a real measured comparison in result.json, observed ${String(error)}`); }
    assert.equal(measured.status, 'measured', `Expected measured comparison, observed ${JSON.stringify(measured)}`);
    for (const name of ['way', 'alone']) {
      const side = measured[name];
      assert.ok(side?.pointJudgments?.length === 6 && Array.isArray(side.falseClaims) && typeof side.minutes === 'number' && side.turns > 0 && side.subscriptions?.length > 0, `Expected six judgments, claims, minutes, turns and subscriptions for ${name}, observed ${JSON.stringify(side)}`);
    }
    assert.ok(measured.verdict, `Expected verdict, observed ${JSON.stringify(measured.verdict)}`);
    ctx.recorder.event('price-letter-verified', { faults: faults.length, seed: ctx.seed });
    return { ok: true as const };
  },
}];
