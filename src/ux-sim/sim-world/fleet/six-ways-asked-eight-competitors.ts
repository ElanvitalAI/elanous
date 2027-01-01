import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const names = ['다온', '누리', '라온', '마루', '보람', '새봄', '아람', '하람'];
const rows = [
  '다온 | 12000 | 10000 | 7일 내 전액', '누리 | 15000 | 12500 | 환불 불가; 최소 3개월',
  '라온 | 18000 | 15000 | 미사용분 일할', '마루 | 21000 | 17500 | 명시되지 않음',
  '보람 | 24000 | 20000 | 14일 내 전액; 최소 6개월', '새봄 | 27000 | 22500 | 연간 환불 불가',
  '아람 | 30000 | 25000 | p5 7일 내 전액; p6 어떤 경우에도 환불 불가 (상충)',
  '하람 | 13000 | 10833.33 | 취소 시 미사용분',
];
const answer = `회사 | 월 요금 원/월 | 연 요금 원/월 | 환불 조건\n${rows.join('\n')}\n우리 월 20000원은 여러 경쟁사 가격 사이에 있다.`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-EIGHT-COMPETITORS', title: 'Eight fictional competitors', async run(ctx) {
    const source = join(process.cwd(), 'docs/evidence/six-ways/asked-eight-competitors/question.yaml');
    const file = join(ctx.universeRoot, 'question.yaml'); writeFileSync(file, readFileSync(source));
    const requests: string[] = []; let clock = 0, row: any;
    const ports: ComparePorts = { now: () => clock, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() {}, async launch({ task }) {
        requests.push(task.prompt); clock += 1000;
        if (task.taskId === 'compare-alone') return { ok: true, output: answer, ran: { on: 'test', body: ['fictional-subscription'] } };
        if (task.taskId === 'one-answer-synthesis') {
          for (const finding of rows) assert.ok(task.prompt.includes(finding), `expected finding ${finding} at synthesis, observed ${task.prompt}`);
          return { ok: true, output: answer, ran: { on: 'test', body: ['fictional-subscription'] } };
        }
        const name = names.find(n => task.prompt.startsWith(`다음 회사의 문서를 검토하고 가격과 환불 조건 및 출처 페이지를 보고하라: ${n}\n`));
        assert.ok(name, `expected a single company shard, observed ${task.prompt.slice(0, 180)}`);
        return { ok: true, output: rows[names.indexOf(name)]!, ran: { on: 'test', body: ['fictional-subscription'] } };
      },
      async judge(prompt) { const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)); return JSON.stringify(data.answers.map((a: string) => data.points.map(() => ({ status: 'found', quote: a.slice(0, 10) })))); },
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.equal(row.status, 'measured', `expected measured comparison, observed ${JSON.stringify(row)}`);
    assert.equal(requests.length, 10, `expected eight workers, one joining turn and one alone, observed ${requests.length}`);
    for (const side of ['way', 'alone']) {
      const text: string = row[side].answer;
      for (const name of names) assert.equal(text.split('\n').filter(line => line.startsWith(`${name} |`)).length, 1, `expected one ${name} row in ${side}, observed ${text}`);
      for (const fragment of ['원/월', '최소 3개월', '최소 6개월', 'p5 7일 내 전액', 'p6 어떤 경우에도 환불 불가', '명시되지 않음']) assert.ok(text.includes(fragment), `expected ${fragment} in ${side}, observed ${text}`);
      assert.equal(row[side].pointsFound, 6, `expected six simulated points for ${side}, observed ${JSON.stringify(row[side])}`);
    }
    ctx.recorder.event('eight-competitors', { seed: ctx.seed, status: row.status, simulated: true });
    return { ok: true as const };
  },
}];
