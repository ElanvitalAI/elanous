import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const folder = resolve('docs/evidence/six-ways/asked-nine-insurance-papers');
const parts: Record<string, string> = {
  가람: '가람 P1 암 진단 3000만원 유효. P2 악성 신생물 최초 진단 2000만원 유효. P3 질병 입원 하루 5만원 유효.',
  나래: '나래 P4 상해 수술 500만원 유효. P5 질병 입원 하루 3만원 2026-11-30 종료. P6 암 진단 1500만원 유효.',
  다온: '다온 P7 상해 입원 하루 4만원, P8 질병 수술 300만원 유효.',
  라온: '라온 P9 골절 진단 100만원 유효.',
};
const joined = '가람 P1 암과 P2 악성 신생물은 같은 진단 범위로 중복된다. 나래 P5는 종료되어 현재 보장이 아니다. 뇌졸중 진단 보장은 아무도 없다. 보험 전문가에게 중복 지급 조건과 필요성을 물어보세요.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-NINE-INSURANCE-PAPERS', title: 'Nine fictional insurance papers joined by person', async run(ctx) {
    const question = resolve(folder, 'question.yaml');
    const seen: string[] = [], prompts: string[] = []; let synthesis = '', row: any, clock = 0;
    const compare: ComparePorts = { now: () => clock, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() {},
      async launch(request) {
        clock += 1000;
        const task = request.task; prompts.push(task.taskId + ': ' + task.prompt);
        if (task.taskId === 'compare-alone') return { ok: true, output: joined, ran: { on: 'test', body: ['fictional-subscription'] } };
        if (task.taskId === 'one-answer-synthesis') {
          synthesis = task.prompt;
          for (const text of Object.values(parts)) assert.ok(synthesis.includes(text), `expected joining prompt to contain ${text}; observed ${synthesis}`);
          return { ok: true, output: joined, ran: { on: 'test', body: ['fictional-subscription'] } };
        }
        const person = Object.keys(parts).find(name => task.prompt.split('\n')[0]!.endsWith(name));
        assert.ok(person, `expected one fictional person's shard, observed ${task.prompt}`);
        seen.push(person);
        return { ok: true, output: parts[person]!, ran: { on: 'test', body: ['fictional-subscription'] } };
      },
      async judge() { return JSON.stringify([Array.from({ length: 6 }, () => ({ status: 'not found' })), Array.from({ length: 6 }, () => ({ status: 'not found' }))]); },
    }) };
    // The command appends its row beside the question, so run against an isolated copy.
    const { copyFileSync } = await import('node:fs');
    const copy = resolve(ctx.universeRoot, 'question.yaml'); copyFileSync(question, copy);
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', copy]);
    assert.deepEqual(seen.sort(), Object.keys(parts).sort(), `expected four person parts, observed ${JSON.stringify({ seen, prompts, row })}`);
    assert.ok(synthesis.includes('암 진단') && synthesis.includes('악성 신생물'), `expected both labels at join, observed ${synthesis}`);
    assert.ok(row.way.answer.includes('P1 암과 P2 악성 신생물') && row.way.answer.includes('중복'), `expected duplicate found in joined answer, observed ${row.way.answer}`);
    assert.ok(row.way.answer.includes('P5는 종료되어 현재 보장이 아니다'), `expected expired P5 excluded, observed ${row.way.answer}`);
    assert.equal(row.status, 'measured', `expected simulated measured row, observed ${JSON.stringify(row)}`);
    const actual = JSON.parse(readFileSync(resolve(folder, 'result.json'), 'utf8'));
    assert.equal(actual.schema, 'six-ways-compare@1', `expected real command row, observed ${JSON.stringify(actual)}`);
    assert.ok(['measured', 'unfinished', 'not measured'].includes(actual.status), `expected honest real status, observed ${JSON.stringify(actual)}`);
    ctx.recorder.event('nine-papers', { simulated: row.status, actual: actual.status });
    return { ok: true as const };
  },
}];
