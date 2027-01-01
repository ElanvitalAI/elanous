import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { parseCompareQuestion, type ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const path = 'docs/evidence/six-ways/asked-why-people-leave/';
const answer = 'A 8일과 C 9일은 면담에서 말한 주말 부담과 맞고 B도 7일이다. 세 명이 6일을 넘었다. 팀장 교체 전에 A와 B가 통보했으므로 교체가 네 명 모두의 원인은 아니다. 임금은 B만 언급했다. 설문 9명 중 6명도 주말 부담을 말했다. 다음 달 주말 근무 상한을 정하고 일정을 고르게 배분하자. D의 면담이 없어 D의 이유는 모른다. 근무시간 규정은 노무사에게 물어보자.';
const parts = [
  'A와 C는 주말 부담, B는 임금, D는 면담 없음.',
  'A 8일, B 7일, C 9일, D 4일. A B C가 6일 초과.',
  '임금을 언급한 사람은 B 한 명.',
  'A와 B의 통보 후 팀장이 교체되었다.',
  '설문 9명 중 6명이 주말 부담을 응답했다.',
  answer,
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-ASKED-WHY-PEOPLE-LEAVE', title: 'Departure records meet the weekend roster', async run(ctx) {
    const text = readFileSync(join(process.cwd(), path, 'question.yaml'), 'utf8');
    const q = parseCompareQuestion(text);
    assert.equal(q.question, '석 달 사이에 네 명이 그만뒀어요. 겹치는 까닭이 있는지 같이 봐 줘.', `expected owner question, observed ${q.question}`);
    assert.equal(q.way.spec.topology.pattern, 'blackboard', `expected blackboard, observed ${q.way.spec.topology.pattern}`);
    assert.equal(q.points.length, 6, `expected six judge points, observed ${q.points.length}`);
    // The committed live row is separate from this simulation; an unavailable
    // subscription must never be presented as a measured verdict.
    const live = JSON.parse(readFileSync(join(process.cwd(), path, 'result.json'), 'utf8'));
    assert.equal(live.schema, 'six-ways-compare@1', `expected live comparison row, observed ${JSON.stringify(live)}`);
    if (live.status === 'not measured') assert.deepEqual([live.way, live.alone, live.verdict], [null, null, null], `expected no live results without a subscription, observed ${JSON.stringify(live)}`);
    const file = join(ctx.universeRoot, 'question.yaml'); writeFileSync(file, text);
    let now = 0, judgeCalls = 0, releases = 0, row: any;
    const prompts: string[] = []; let synthesisTask = '';
    const compare: ComparePorts = { now: () => now, random: () => ctx.seed % 2 ? 0.1 : 0.9, reserve: async () => ({
      release() { releases++; },
      async launch(request) {
        const { taskId, prompt } = request.task; prompts.push(prompt); now += 1000;
        if (taskId.startsWith('board-6-')) synthesisTask = prompt;
        const index = /^board-(\d+)-/.exec(taskId);
        const output = index ? JSON.stringify({ answer: parts[Number(index[1]) - 1], shared: [] }) : answer;
        return { ok: true, output, ran: { on: 'test', body: ['fictional-subscription'] } };
      },
      async judge(prompt) {
        judgeCalls++;
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        assert.deepEqual(data.points, q.points, `expected private rubric, observed ${JSON.stringify(data.points)}`);
        return JSON.stringify({ points: data.answers.map((a: string) => q.points.map(() => ({ status: 'found', quote: a }))), falseClaims: [[], []] });
      },
    }) };
    const fleet = new Command('fleet');
    registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare });
    await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
    assert.ok(synthesisTask.includes(parts[0]!) && synthesisTask.includes(parts[1]!), `expected board synthesis to receive both interviews and roster; observed ${synthesisTask}`);
    assert.ok(prompts.every(prompt => q.points.every(point => !prompt.includes(point))), `expected rubric withheld from members, observed ${JSON.stringify(prompts)}`);
    assert.equal(row?.status, 'measured', `expected simulated measurement, observed ${JSON.stringify(row)}`);
    for (const side of ['way', 'alone']) {
      const value = row[side];
      assert.equal(value.status, 'done', `expected ${side} done, observed ${JSON.stringify(value)}`);
      assert.equal(value.pointsFound, 6, `expected six simulated points for ${side}, observed ${JSON.stringify(value)}`);
      assert.deepEqual(value.falseClaims, [], `expected no simulated false claims for ${side}, observed ${JSON.stringify(value.falseClaims)}`);
      assert.ok(value.minutes > 0 && value.turns > 0 && value.subscriptions.includes('fictional-subscription'), `expected simulated time, turns and subscription for ${side}, observed ${JSON.stringify(value)}`);
      assert.ok(value.answer.includes('교체 전에 A와 B가 통보') && value.answer.includes('네 명 모두의 원인은 아니다'), `expected chronology, observed ${value.answer}`);
    }
    assert.equal(row.verdict?.result, 'equal', `expected equal simulated answers, observed ${JSON.stringify(row.verdict)}`);
    assert.ok(judgeCalls > 0 && releases === 1, `expected judge and released reservation, observed judge=${judgeCalls} releases=${releases}`);
    const saved = JSON.parse(readFileSync(`${file}.six-ways-compare.jsonl`, 'utf8').trim());
    assert.deepEqual(saved, row, `expected saved row equal to emitted row, observed ${JSON.stringify(saved)}`);
    ctx.recorder.event('departures-comparison', { seed: ctx.seed, status: row.status, simulated: true });
    return { ok: true as const };
  },
}];
