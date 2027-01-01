import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

// Scripted responses exercise the wiring, not the quality of a live answer.
const answer = '조건: 여덟 명. 일정: 1일 10분, 2일 15분, 3일 20분 걷기. 매 끼니 해산물 없는 식사. 둘째 날 합류. 자동차 두 대와 카시트. 비용: 총 200만 원. 준비물: 걷기용 신발과 카시트.';
const quotes = ['1일 10분, 2일 15분, 3일 20분', '매 끼니 해산물 없는 식사', '둘째 날 합류', '총 200만 원', '자동차 두 대와 카시트', '걷기용 신발과 카시트'];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-GRANDMOTHER-IS-SEVENTY', title: 'A birthday trip planned in sequence', async run(ctx) {
    const file = join(ctx.universeRoot, 'birthday.yaml');
    writeFileSync(file, readFileSync('docs/evidence/six-ways/asked-grandmother-is-seventy/question.yaml'));
    let row: any, clock = 0; const prompts: string[] = [];
    const compare: ComparePorts = { now: () => clock, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() {},
      async launch(request) { prompts.push(request.task.prompt); clock += 1000; return { ok: true, output: answer, ran: { on: 'test', body: ['subscription-test'] } }; },
      async judge(prompt) {
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        return JSON.stringify({ points: data.answers.map(() => quotes.map(quote => ({ status: 'found', quote }))), falseClaims: data.answers.map(() => []) });
      },
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.equal(row?.status, 'measured', `expected simulated comparison measured, observed ${JSON.stringify(row)}`);
    for (const side of ['way', 'alone']) {
      assert.equal(row[side].pointsFound, 6, `expected six simulated points for ${side}, observed ${JSON.stringify(row[side])}`);
      assert.ok(row[side].answer.includes('3일 20분'), `expected third day walking limit, observed ${row[side].answer}`);
    }
    assert.equal(row.way.turns, 5, `expected four stages and synthesis, observed ${row.way.turns}`);
    assert.ok(prompts.some(p => p.includes('조건: 여덟 명')), `expected a stage to receive the preceding answer, observed ${JSON.stringify(prompts)}`);
    assert.ok(prompts.some(p => p.includes('합계가 240만 원을 넘으면 일정을 수정하거나 예산 초과라고 명시한다')), 'expected the over-budget instruction to reach the sequential stages');
    return { ok: true as const };
  },
}];
