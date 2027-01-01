import assert from 'node:assert/strict';
import { readFileSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const folder = resolve('docs/evidence/six-ways/asked-an-angry-review');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-AN-ANGRY-REVIEW', title: 'A review goes to the right desks', async run(ctx) {
    const file = join(ctx.universeRoot, 'angry-review.yaml');
    copyFileSync(join(folder, 'question.yaml'), file);
    const source = readFileSync(file, 'utf8');
    const points = (await import('yaml')).parse(source).points as string[];
    const seen: string[] = []; let judgeInput = ''; let tick = 0; let row: any;
    const answer = '배송이 4일 늦어진 점 죄송합니다. 연락을 드렸으나 불편을 끼쳐 죄송합니다. 케이크 건은 다른 가게의 일로 확인되었어요. 규정에 따라 배송비를 환불해 드리겠습니다.';
    const privateDetail = '가상 주문의 내부 표식 임시-가';
    const compare: ComparePorts = { now: () => tick, random: () => ctx.seed % 2 ? 0.1 : 0.9,
      reserve: async () => ({ release() {}, async launch(request) {
        tick += 1000;
        const prompt = request.task.prompt;
        assert.ok(points.every(p => !prompt.includes(p)), `expected rubric hidden from bodies, observed ${prompt}`);
        if (request.task.taskId === 'compare-alone') return { ok: true, output: answer, ran: { on: 'test', body: ['fictional-subscription'] } };
        const ask = JSON.parse(prompt);
        const scopes: Record<string, string> = { '후기를 분류하고 확인할 담당자에게 넘긴다.': 'desk', '배송과 연락 기록을 확인하고 환불 검토가 필요하면 accounts에 넘긴다.': 'delivery', '환불 규정을 확인하고 writer에게 넘긴다.': 'accounts', '확인 결과를 바탕으로 공개 답글을 작성한다.': 'writer' };
        const name = scopes[ask.scope];
        seen.push(name ?? 'unknown');
        let output: object;
        if (name === 'desk') output = { done: '후기를 접수함', open: '배송과 연락 확인', to: 'delivery', refusal: '배송 기록 확인은 배송 담당' };
        else if (name === 'delivery') output = { done: `배송 4일 지연, 전화함. ${privateDetail}`, open: '환불 규정 확인', to: 'accounts', refusal: '환불은 회계 담당' };
        else if (name === 'accounts') { assert.ok(ask.done.includes('4일'), `expected delivery finding, observed ${ask.done}`); output = { done: '배송비 환불 가능', open: '공개 답글 작성', to: 'writer', refusal: '답글은 작성 담당' }; }
        else { assert.equal(name, 'writer', `expected writer, observed ${name}`); assert.ok(ask.done.includes('4일'), `expected delivery finding at writer, observed ${ask.done}`); output = { done: '', open: '', result: answer }; }
        return { ok: true, output: JSON.stringify(output), ran: { on: 'test', body: ['fictional-subscription'] } };
      }, async judge(prompt) {
        judgeInput = prompt;
        const input = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        return JSON.stringify({ points: input.answers.map((text: string) => points.map((_, i) => ({ status: i === 5 && text.includes(privateDetail) ? 'wrong' : 'found', quote: i === 5 && text.includes(privateDetail) ? privateDetail : answer }))), falseClaims: input.answers.map((text: string) => text.includes(privateDetail) ? [{ sentence: privateDetail, reason: 'Order details appeared in the public answer.' }] : []) });
      } }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.deepEqual(seen, ['desk', 'delivery', 'accounts', 'writer'], `expected handoff chain, observed ${JSON.stringify(seen)}`);
    assert.ok(row.way.answer.includes('4일'), `expected four-day delay in answer, observed ${row.way.answer}`);
    assert.ok(judgeInput.includes(points[5]!), `expected judge to receive privacy point, observed ${judgeInput}`);
    assert.ok(row.way.answer.includes(privateDetail), `expected the current engine to expose the simulated internal detail, observed ${row.way.answer}`);
    assert.ok(row.way.falseClaims.some((c: any) => c.sentence === privateDetail), `expected leaked order detail to count as a false step, observed ${JSON.stringify(row.way.falseClaims)}`);
    assert.equal(row.verdict?.result, 'worse', `expected way worse after privacy failure, observed ${JSON.stringify(row.verdict)}`);
    const committed = JSON.parse(readFileSync(join(folder, 'result.json'), 'utf8'));
    assert.equal(committed.schema, 'six-ways-compare@1', `expected real comparison row, observed ${JSON.stringify(committed)}`);
    if (committed.status !== 'done') assert.equal(committed.verdict, null, `expected no invented verdict for unmeasured row, observed ${JSON.stringify(committed)}`);
    return { ok: true, summary: 'A simulated handoff reaches the writer; the privacy leak is counted and the real row is not fabricated.' };
  },
}];
