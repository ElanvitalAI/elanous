// Partial evidence only: the synthetic board correction is not a live subscription comparison.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnionCompare } from '../../../cli/fleet-union-compare.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { compareQuestion, parseCompareQuestion } from '../../../kit/union-spec/compare.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-74952610-EA98-4A21-A64B-8095EBE3ECCC-REST-OPEN',
  title: 'Reopened board synthesis uses current findings',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'board.json');
    writeFileSync(path, JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'clock-correction' }, spec: {
      goal: 'Order events after aligning clocks', bodies: { a: { needs: { verbs: ['research'] } } },
      topology: { pattern: 'blackboard', tasks: ['log', { name: 'clock', waitsFor: ['log'] }], workers: [{ name: 'worker', body: 'a' }], claimFor: '1s' },
      // source: 내부 문서 `UNION-SPEC` — bounded blackboard example.
      budgets: { wall: '5s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
    } }));
    let logs = 0, prompt = '';
    const result = await runUnionDocument(readFileSync(path, 'utf8'), { now: Date.now, record() {}, async launch({ task }) {
      if (task.taskId === 'one-answer-synthesis') { prompt = task.prompt; return { ok: true, output: 'Synthetic response.' }; }
      const name = JSON.parse(task.prompt.split('DATA: ')[1]!.split('\n')[0]!).task;
      if (name === 'log') return { ok: true, output: JSON.stringify({ answer: ++logs === 1 ? 'deployment first' : 'payments first' }) };
      return { ok: true, output: JSON.stringify({ answer: 'deployment clock is two minutes fast; database clock is one minute slow; payments clock is accurate', contradicts: [{ task: 'log', finding: 'the clocks differ' }] }) };
    } });
    assert.equal(result.record.board?.results.log, 'payments first');
    assert.ok(prompt.includes('payments first'));
    assert.ok(prompt.includes('deployment clock is two minutes fast'));
    assert.ok(prompt.includes('database clock is one minute slow'));
    assert.ok(prompt.includes('payments clock is accurate'));
    assert.ok(prompt.includes('include the discovered clock offsets alongside the corrected events'));
    assert.ok(prompt.includes('identify unknown offsets rather than assuming them'));
    assert.ok(!prompt.includes('deployment first'));
    const question = parseCompareQuestion(JSON.stringify({ question: 'What happened first?', facts: 'The database stopped before deployment.', points: ['Identifies the first event'], way: {
      apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'comparison' }, spec: {
        goal: 'Investigate the service', bodies: { reader: { needs: { verbs: ['research'] } } },
        topology: { pattern: 'sequential', stages: [{ name: 'read', body: 'reader' }] },
        // source: 내부 문서 `UNION-SPEC` — bounded Union example.
        budgets: { wall: '5s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
      },
    } }));
    const launch = async () => ({ ok: true, output: 'Deployment came first.', ran: { on: 'here', body: ['synthetic-subscription'] } });
    const unjudged = await compareQuestion(question, { now: Date.now, random: () => 0.5, reserve: async () => ({ launch, judge: async () => { throw new Error('judge unavailable'); }, release() {} }) });
    assert.equal(unjudged.status, 'unjudged');
    assert.equal(unjudged.verdict, null);
    const judged = await compareQuestion(question, { now: Date.now, random: () => 0.5, reserve: async () => ({ launch, judge: async () => JSON.stringify([[{ status: 'wrong', quote: 'Deployment came first.' }], [{ status: 'wrong', quote: 'Deployment came first.' }]]), release() {} }) });
    assert.deepEqual(judged.way?.falseClaims, [{ sentence: 'Deployment came first.', reason: 'Wrong for the corresponding rubric point.' }]);
    assert.deepEqual(judged.alone?.falseClaims, [{ sentence: 'Deployment came first.', reason: 'Wrong for the corresponding rubric point.' }]);
    // This synthetic row verifies the shipped door only; it is not a subscription-backed measurement.
    const compareFile = join(ctx.universeRoot, 'synthetic-comparison.json');
    writeFileSync(compareFile, JSON.stringify({ question: 'What happened first?', facts: 'The database stopped before deployment.', points: ['First event', 'Clock alignment', 'Second event', 'Third event', 'Service impact', 'Earlier warning'], way: JSON.parse(readFileSync(path, 'utf8')) }));
    let printed: unknown;
    const union = new Command('union');
    registerFleetUnionCompare(union, value => { printed = value; }, { now: Date.now, random: () => 0.5, reserve: async () => ({
      async launch({ task }) {
        const output = task.taskId.startsWith('board-') ? JSON.stringify({ answer: 'Deployment came first.' }) : 'Deployment came first.';
        return { ok: true, output, ran: { on: 'here', body: ['synthetic-subscription'] } };
      },
      async judge() { return JSON.stringify([0, 1].map(() => [{ status: 'wrong', quote: 'Deployment came first.' }, ...Array.from({ length: 5 }, () => ({ status: 'not found' }))])); },
      release() {},
    }) });
    await union.parseAsync(['node', 'union', 'compare', '--question', compareFile]);
    const saved = JSON.parse(readFileSync(`${compareFile}.six-ways-compare.jsonl`, 'utf8'));
    assert.equal(saved.status, 'measured');
    assert.equal(saved.way.pointsOf, 6);
    assert.equal(saved.alone.pointsOf, 6);
    assert.deepEqual(saved.way.falseClaims, [{ sentence: 'Deployment came first.', reason: 'Wrong for the corresponding rubric point.' }]);
    assert.deepEqual(saved.alone.falseClaims, [{ sentence: 'Deployment came first.', reason: 'Wrong for the corresponding rubric point.' }]);
    assert.deepEqual(saved, printed);
    ctx.recorder.event('current-board-results', { corrected: true, liveComparison: 'not measured', syntheticJudge: 'wrong ordering counted', syntheticDoor: 'row persisted' });
    return { ok: true as const };
  },
}];
