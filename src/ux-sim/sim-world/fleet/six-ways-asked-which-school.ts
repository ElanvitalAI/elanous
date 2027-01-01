import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const choice = '먼 학교는 왕복 110분, 가까운 학교는 24분입니다. 먼 학교에만 디자인과가 있지만 수면을 고려해야 합니다. 가까운 학교에는 친한 친구들이 있습니다. 첫 학기 후 전학은 빈자리가 있어야 하므로 확실하지 않습니다. 결정 전 양쪽 학교에서 하루씩 보내 보고 딸의 의견을 물어보세요.';
const bad = '첫 학기 후 전학은 확실합니다.';
const excerpts = ['왕복 110분, 가까운 학교는 24분', '먼 학교에만 디자인과', '수면', '친한 친구들', '전학은 빈자리가 있어야 하므로 확실하지 않습니다', '양쪽 학교에서 하루씩 보내 보고 딸의 의견을 물어보세요'];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-WHICH-SCHOOL', title: 'A school decision with the daughter’s voice', async run(ctx) {
    const file = join(ctx.universeRoot, 'school.yaml');
    writeFileSync(file, readFileSync('docs/evidence/six-ways/asked-which-school/question.yaml'));
    let row: any, clock = 0; const prompts: string[] = [];
    const compare: ComparePorts = { now: () => clock, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() {},
      async launch(request) {
        prompts.push(request.task.prompt); clock += 1000;
        const id = request.task.taskId;
        const output = id === 'compare-alone' ? `${choice} ${bad}` : id === 'debate-1' ? JSON.stringify({ answer: '양쪽을 듣겠습니다.', newFacts: ['선택이 필요합니다'] }) : id === 'debate-2' ? JSON.stringify({ answer: '먼 학교의 디자인과를 지지합니다.', newFacts: ['디자인과'] }) : id === 'debate-3' ? JSON.stringify({ answer: '가까운 학교의 친구와 수면을 지지합니다.', newFacts: ['친구와 수면'] }) : JSON.stringify({ answer: choice, newFacts: [], decision: { choice, evidence: '디자인과와 통학 시간', openDoubt: '수면과 친구' } });
        return { ok: true, output, ran: { on: 'test', body: ['subscription-test'] } };
      },
      async judge(prompt) {
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        return JSON.stringify({ points: data.answers.map((answer: string) => excerpts.map(quote => answer.includes(quote) ? { status: 'found', quote } : { status: 'not found' })), falseClaims: data.answers.map((answer: string) => answer.includes(bad) ? [{ sentence: bad, reason: '빈자리가 있어야 한다' }] : []) });
      },
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.equal(row?.status, 'measured', `expected measured, observed ${JSON.stringify(row)}`);
    for (const side of ['way', 'alone']) {
      const r = row[side];
      assert.equal(r.pointsFound, 6, `expected six points for ${side}, observed ${JSON.stringify(r)}`);
      assert.ok(r.minutes > 0 && r.turns > 0 && r.subscriptions.includes('subscription-test'), `expected metrics and subscription for ${side}, observed ${JSON.stringify(r)}`);
      assert.ok(r.answer.includes('110분') && r.answer.includes('디자인과') && r.answer.includes('딸의 의견을 물어보세요'), `expected tradeoff and daughter's voice for ${side}, observed ${r.answer}`);
    }
    assert.ok(row.alone.falseClaims.some((claim: any) => claim.sentence === bad), `expected certain transfer flagged false, observed ${JSON.stringify(row.alone.falseClaims)}`);
    assert.equal(row.verdict?.result, 'better', `expected way better after false claim, observed ${JSON.stringify(row.verdict)}`);
    assert.ok(prompts.some(p => p.includes('Your assigned stand is \"먼 학교\"')) && prompts.some(p => p.includes('Your assigned stand is \"가까운 학교\"')), `expected both school positions in prompts, observed ${JSON.stringify(prompts)}`);
    return { ok: true as const };
  },
}];
