import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import type { ComparePorts } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

const good = 'Three marbles fit.';
// Exactly twice the length of the good answer.
const bad = 'Four marbles fit. Padding padding...';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-THE-JUDGE-DOES-NOT-KNOW-WHO', title: 'A blind point judge checks both orders', async run(ctx) {
    const file = join(ctx.universeRoot, 'blind-question.yaml');
    const points = ['correct capacity', 'colour', 'shape'];
    writeFileSync(file, stringify({ question: 'How many marbles fit?', facts: 'The vessel holds 3 marbles.', points, way: {
      apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'trial' }, spec: { goal: 'Reason.', bodies: { reader: { needs: { verbs: ['research'] } } }, topology: { pattern: 'sequential', stages: [{ name: 'reason', body: 'reader' }] }, budgets: { wall: '1m', gbHours: 1, members: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 } } } }));
    assert.equal(bad.length, good.length * 2, `expected worse answer twice as long, observed ${good.length} and ${bad.length}`);
    const run = async (flip: boolean) => {
      const prompts: string[] = []; let row: any; let releases = 0;
      const ports: ComparePorts = { now: () => 0, random: () => flip ? 0 : 1, reserve: async () => ({
        release() { releases++; },
        async launch(request) { return { ok: true, output: request.task.taskId === 'compare-alone' ? bad : `We discussed this. reader: ${good}`, ran: { on: 'test', body: ['private-subscription'] } }; },
        async judge(prompt) {
          prompts.push(prompt);
          const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
          return JSON.stringify(data.answers.map((answer: string, position: number) => answer === good
            ? [{ status: 'found', quote: good }, { status: position === 0 ? 'found' : 'not found', quote: good }, { status: 'found', quote: 'not in this answer' }]
            : [{ status: 'wrong', quote: 'Four marbles fit.' }, { status: 'not found' }, { status: 'not found' }]));
        },
      }) };
      const fleet = new Command('fleet');
      registerFleetUnion(fleet, { root: () => ctx.universeRoot, execute: (async () => { throw new Error('unexpected execution'); }) as never, print: value => { row = value; }, compare: ports });
      await fleet.parseAsync(['node', 'fleet', 'union', 'compare', '--question', file]);
      return { row, prompts, releases };
    };
    const a = await run(false), b = await run(true);
    for (const trial of [a, b]) {
      assert.equal(trial.row?.verdict?.result, 'better', `expected good answer wins by counts, observed ${JSON.stringify(trial.row)}`);
      assert.deepEqual([trial.row.way.pointsFound, trial.row.alone.pointsFound, trial.row.alone.falseClaims.length], [1, 0, 1], `expected counts 1/0 and one wrong, observed ${JSON.stringify(trial.row)}`);
      assert.deepEqual(trial.row.way.pointJudgments.map((p: any) => p.status), ['found', 'not sure', 'not found'], `expected uncertain order-dependent point and no invented quote credit, observed ${JSON.stringify(trial.row.way.pointJudgments)}`);
      assert.equal(trial.prompts.length, 2, `expected two judge calls, observed ${trial.prompts.length}`);
      assert.equal(trial.releases, 1, `expected one release, observed ${trial.releases}`);
      for (const prompt of trial.prompts) {
        assert.ok(!/reader|discussed|private-subscription|compare-alone|way|several/i.test(prompt), `expected no provenance, observed ${prompt}`);
        const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
        assert.deepEqual([...data.answers].sort(), [good, bad].sort(), `expected neutral answers, observed ${JSON.stringify(data.answers)}`);
      }
      const orders = trial.prompts.map(p => JSON.parse(p.slice(p.indexOf('\n') + 1)).answers);
      assert.deepEqual(orders[0], [...orders[1]].reverse(), `expected opposite orders, observed ${JSON.stringify(orders)}`);
    }
    assert.deepEqual([a.row.way.pointsFound, a.row.alone.pointsFound, a.row.verdict.result], [b.row.way.pointsFound, b.row.alone.pointsFound, b.row.verdict.result], `expected same counts in either initial order, observed ${JSON.stringify([a.row, b.row])}`);
    ctx.recorder.event('blind-judge', { seed: ctx.seed, counts: [a.row.way.pointsFound, a.row.alone.pointsFound] });
    return { ok: true as const };
  },
}];
