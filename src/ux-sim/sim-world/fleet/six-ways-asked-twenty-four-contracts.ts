import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { parseCompareQuestion, type ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const fixture = 'docs/evidence/six-ways/asked-twenty-four-contracts/question.yaml';
const expectedQuestion = '거래 계약서 24건에서 자동 연장되는 날짜랑 해지 조건만 뽑아 줘. 이번 달에 손봐야 할 게 있는지도.';
const table = (rows: string[]) => ['| 계약 | 조치일 | 갱신 | 해지 조건 |', '| --- | --- | --- | --- |', ...rows].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-TWENTY-FOUR-CONTRACTS', title: 'Twenty-four synthetic contracts divided and compared', async run(ctx) {
    const source = readFileSync(fixture, 'utf8');
    const q = parseCompareQuestion(source);
    assert.equal(q.question, expectedQuestion, `expected the owner's question, observed ${q.question}`);
    const lines = q.facts.split('\n').filter(line => /^C\d\d /.test(line));
    assert.equal(lines.length, 24, `expected 24 independent contracts, observed ${lines.length}`);
    const facts = new Map(lines.map(line => [line.slice(0, 3), line]));
    const makeRow = (id: string) => {
      const line = facts.get(id);
      assert.ok(line, `expected a fact for ${id}, observed none`);
      if (id === 'C06' || id === 'C07') return `| ${id} | 기재 없음 | 자동 연장 없음 | 종료 30일 전 서면 통지 (종료일 기재 없음) |`;
      if (Number(id.slice(1)) <= 5) {
        const deadline = line.match(/(2026-12-\d\d)까지/)?.[1];
        const renewal = line.match(/자동 연장: (2027-\d\d-\d\d)/)?.[1];
        assert.ok(deadline && renewal, `expected deadline and renewal for ${id}, observed ${line}`);
        return `| ${id} | ${deadline} | ${renewal} | 갱신 거절 서면 통지 또는 중대한 위반 시 시정 요구 후 30일 |`;
      }
      const dates = [...line.matchAll(/종료일(?:을)? (2027-\d\d-\d\d)/g)].map(m => m[1]!);
      assert.ok(dates.length, `expected stated end date for ${id}, observed ${line}`);
      const date = new Date(`${dates.at(-1)}T00:00:00Z`); date.setUTCDate(date.getUTCDate() - 30);
      return `| ${id} | ${date.toISOString().slice(0, 10)} | 자동 연장 없음 | 종료 30일 전 서면 통지 또는 중대한 위반 시 시정 요구 후 30일${id === 'C08' ? ' (추가 합의서 우선)' : ''} |`;
    };
    const rows = [...facts.keys()].map(makeRow);
    const ordered = [...rows].sort((a, b) => (a.split('|')[2]!.trim() === '기재 없음' ? '9999' : a.split('|')[2]!.trim()).localeCompare(b.split('|')[2]!.trim() === '기재 없음' ? '9999' : b.split('|')[2]!.trim()));
    const answer = `${table(ordered)}\n이번 달 C01의 통지 기한이 9일 남았습니다. 법률 전문가에게 통지의 도달 요건과 추가 합의서 효력을 확인하세요.`;
    const file = join(ctx.universeRoot, 'question.yaml'); writeFileSync(file, source);
    let row: any, time = 0, judgeCalls = 0; const requests: { id: string; prompt: string; output: string }[] = [];
    const ports: ComparePorts = { now: () => time, random: () => ctx.seed % 2 ? 0.1 : 0.9, async reserve() { return {
      release() {}, async launch(request) {
        time += 1000;
        const id = request.task.taskId;
        let output: string;
        if (id === 'compare-alone') output = answer;
        else if (id === 'one-answer-synthesis') {
          for (const contract of facts.keys()) assert.ok(request.task.prompt.includes(contract), `expected synthesis to receive ${contract}, observed ${request.task.prompt}`);
          output = answer;
        } else {
          const shard = Number(id.match(/:s(\d+)#/)?.[1]);
          assert.ok(shard >= 1 && shard <= 4, `expected a worker shard 1..4, observed ${id}`);
          const part = rows.slice((shard - 1) * 6, shard * 6);
          for (const r of part) assert.ok(request.task.prompt.includes(r.split('|')[1]!.trim()), `expected shard ${shard} to receive its contract, observed ${request.task.prompt}`);
          output = table(part);
        }
        requests.push({ id, prompt: request.task.prompt, output });
        return { ok: true, output, ran: { on: 'test', body: ['synthetic-subscription'] } };
      }, async judge(prompt) {
        judgeCalls++;
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        return JSON.stringify(data.answers.map((text: string) => q.points.map(() => ({ status: 'found', quote: text.slice(0, 1) }))));
      },
    }; } };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.equal(row?.status, 'measured', `expected synthetic comparison measured, observed ${JSON.stringify(row)}`);
    const workers = requests.filter(r => /:s\d+#/.test(r.id));
    assert.equal(workers.length, 4, `expected four worker answers, observed ${JSON.stringify(requests.map(r => r.id))}`);
    assert.ok(workers.every(r => q.points.every(point => !r.prompt.includes(point))), `expected hidden judge points, observed worker prompts ${JSON.stringify(workers)}`);
    assert.equal(judgeCalls, 2, `expected two blind judge calls, observed ${judgeCalls}`);
    for (const side of ['way', 'alone']) {
      const result = row[side];
      const resultRows = result.answer.split('\n').filter((line: string) => /^\| C\d\d \|/.test(line));
      const ids = resultRows.map((line: string) => line.split('|')[1].trim());
      assert.deepEqual([...ids].sort(), [...facts.keys()].sort(), `expected all 24 contracts once in ${side}, observed ${JSON.stringify(ids)}`);
      assert.deepEqual(resultRows, ordered, `expected one table in action-date order for ${side}, observed ${JSON.stringify(resultRows)}`);
      for (const id of ['C06', 'C07']) {
        const found = resultRows.find((line: string) => line.includes(`| ${id} |`));
        assert.ok(found?.includes('기재 없음') && !/202\d-\d\d-\d\d/.test(found), `expected ${id} date not stated without a guess, observed ${found}`);
      }
      assert.equal(result.pointsFound, 5, `expected five synthetic judgments for ${side}, observed ${JSON.stringify(result)}`);
      assert.ok(result.minutes > 0 && result.turns > 0 && result.subscriptions.includes('synthetic-subscription') && Array.isArray(result.falseClaims), `expected synthetic metrics for ${side}, observed ${JSON.stringify(result)}`);
    }
    assert.equal(row.verdict?.result, 'equal', `expected synthetic equal verdict, observed ${JSON.stringify(row.verdict)}`);
    const recorded = JSON.parse(readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim());
    assert.deepEqual(recorded, row, `expected shipped entry to record its row, observed ${JSON.stringify(recorded)}`);
    const actual = JSON.parse(readFileSync('docs/evidence/six-ways/asked-twenty-four-contracts/result.json', 'utf8'));
    assert.ok(['measured', 'not measured', 'unfinished'].includes(actual.status), `expected an honest actual run status, observed ${JSON.stringify(actual)}`);
    ctx.recorder.event('twenty-four-contracts', { question: q.question, syntheticStatus: row.status, actualStatus: actual.status, seed: ctx.seed });
    return { ok: true as const };
  },
}];
