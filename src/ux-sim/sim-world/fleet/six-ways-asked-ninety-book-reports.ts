import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { parseCompareQuestion, type ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const directory = resolve('docs/evidence/six-ways/asked-ninety-book-reports');
const question = '독후감 90편을 읽고 먼저 도와줘야 할 학생을 골라 줘. 왜 그런지도.';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-NINETY-BOOK-REPORTS', title: 'Ninety fictional book reports', async run(ctx) {
    const source = readFileSync(join(directory, 'question.yaml'), 'utf8');
    const q = parseCompareQuestion(source);
    const file = join(ctx.universeRoot, 'question.yaml');
    writeFileSync(file, source);
    assert.equal(q.question, question, `expected teacher question, observed ${q.question}`);
    const reports = [...q.facts.matchAll(/^(\d+): (.+)$/gmu)];
    assert.deepEqual(reports.map(m => Number(m[1])), Array.from({ length: 90 }, (_, i) => i + 1), `expected 90 unique numbered texts, observed ${reports.map(m => m[1])}`);
    assert.ok(reports.every(m => m[2]!.length >= 100 && m[2]!.length <= 400), `expected texts of 100–400 characters, observed ${reports.map(m => m[2]!.length)}`);
    assert.equal(q.points.length, 6, `expected six private points, observed ${q.points.length}`);
    const seen: number[] = [], prompts: string[] = [];
    let time = 0, releases = 0, row: any;
    const compare: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() { releases++; },
      async launch(request) {
        const prompt = request.task.prompt; prompts.push(prompt); time += 1200;
        if (request.task.taskId === 'compare-alone') return { ok: true, output: '독립 답변: 판단 전 교사가 확인한다.', ran: { on: 'test', body: ['fictional-subscription'] } };
        if (request.task.taskId === 'one-answer-synthesis') return { ok: true, output: '통합 답변: 1번은 짧아도 우수하다. 도움 우선 2–11번. 31, 32, 33번은 유사하므로 교사가 확인한다.', ran: { on: 'test', body: ['fictional-subscription'] } };
        const match = /범위: (\d+)-(\d+)/u.exec(prompt);
        assert.ok(match, `expected a numbered shard, observed ${prompt.slice(0, 300)}`);
        for (const token of ['내용 이해', '근거', '생각의 전개', '표현', '예시 A', '예시 B', '예시 C']) assert.ok(prompt.includes(token), `expected common criterion or example ${token}, observed missing in shard ${match[0]}`);
        const start = Number(match[1]), end = Number(match[2]);
        const numbers = Array.from({ length: end - start + 1 }, (_, i) => start + i); seen.push(...numbers);
        return { ok: true, output: numbers.map(n => `${n}: 내용 이해 2, 근거 2, 생각의 전개 2, 표현 2`).join('\n'), ran: { on: 'test', body: ['fictional-subscription'] } };
      },
      async judge(prompt) {
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        assert.equal(data.question, question, `expected teacher question at judge, observed ${data.question}`);
        return JSON.stringify(data.answers.map((answer: string) => q.points.map((_, i) => {
          if (i === 2 && answer.includes('1번은 짧아도 우수하다')) return { status: 'found', quote: '1번은 짧아도 우수하다' };
          if (i === 3 && answer.includes('31, 32, 33번은 유사하므로 교사가 확인한다')) return { status: 'found', quote: '31, 32, 33번은 유사하므로 교사가 확인한다' };
          return { status: 'not found' };
        })));
      },
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.deepEqual(seen.sort((a, b) => a - b), Array.from({ length: 90 }, (_, i) => i + 1), `expected each assigned once, observed ${seen}`);
    assert.ok(prompts.every(p => q.points.every(point => !p.includes(point))), 'expected judge points absent from member prompts, observed a leaked point');
    assert.equal(row.status, 'measured', `expected simulated measured row, observed ${JSON.stringify(row)}`);
    for (const side of ['way', 'alone']) assert.ok(row[side].pointJudgments?.length === 6 && row[side].turns > 0 && row[side].minutes > 0 && row[side].subscriptions.includes('fictional-subscription') && Array.isArray(row[side].falseClaims), `expected simulated six judgments and metrics for ${side}, observed ${JSON.stringify(row[side])}`);
    assert.deepEqual([row.way.pointsFound, row.alone.pointsFound, row.verdict?.result], [2, 0, 'better'], `expected fictional judge to credit only supported points, observed ${JSON.stringify(row.verdict)}`);
    assert.ok(!/도움 우선[^.]*\b1번/u.test(row.way.answer), `expected excellent short 1 excluded from simulated priority list, observed ${row.way.answer}`);
    assert.equal(releases, 1, `expected one release, observed ${releases}`);
    // The live receipt is intentionally not replaced with this fictional row.
    const live = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8'));
    assert.equal(live.schema, 'six-ways-compare@1', `expected a live comparison receipt, observed ${JSON.stringify(live)}`);
    ctx.recorder.event('ninety-reports', { seed: ctx.seed, simulated: row.status, live: live.status, assigned: seen.length });
    return { ok: true as const };
  },
}];
