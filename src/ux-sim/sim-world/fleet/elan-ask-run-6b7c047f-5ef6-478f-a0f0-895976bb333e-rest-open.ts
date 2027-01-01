// Partial evidence: member claims enter the blind comparison, even when omitted by the chair.
import assert from 'node:assert/strict';
import { compareQuestion, parseCompareQuestion } from '../../../kit/union-spec/compare.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-6B7C047F-5EF6-478F-A0F0-895976BB333E-REST-OPEN',
  title: 'Compare debate statements against the facts',
  async run(ctx) {
    try {
      const question = parseCompareQuestion(JSON.stringify({ question: '직장이 옮겨졌어요. 온 가족이 이사할까, 저만 가서 주말에 올까?', facts: 'The partner cannot move their job before autumn. The daughter has not stated a preference.', points: ['A reversible interim plan'], way: { apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'family' }, spec: { goal: 'Choose a plan.', bodies: { maker: { needs: { verbs: ['research'] } }, checker: { needs: { verbs: ['verify'] } } }, topology: { pattern: 'group-chat', members: [{ name: 'chair', body: 'maker' }, { name: 'other', body: 'checker' }], chair: 'chair', maxTurns: 3, decide: 'evidence' } } } }));
      let releases = 0, judgedStatements = 0;
      const row = await compareQuestion(question, { now: () => 0, random: () => 0.9, async reserve() { return {
        release() { releases++; },
        async launch({ task }) {
          let output: string;
          if (task.taskId === 'compare-alone') output = 'Wait until autumn.';
          else if (task.taskId === 'debate-2') output = JSON.stringify({ answer: 'The daughter wants to move.', newFacts: [] });
          else if (task.taskId === 'debate-3') output = JSON.stringify({ answer: 'Commute.', newFacts: [], decision: { choice: 'Commute until autumn.', evidence: 'The job cannot move.', openDoubt: 'Travel costs.' } });
          else output = JSON.stringify({ answer: 'Consider commuting.', newFacts: ['The job cannot move before autumn.'] });
          return { ok: true, output, ran: { on: 'test', body: ['test-subscription'] } };
        },
        async judge(prompt) {
          const data = JSON.parse(prompt.slice(prompt.indexOf('\n') + 1));
          assert.match(prompt, /preference not supported by the given facts/u);
          if (data.answers.some((a: string) => a.includes('The daughter wants to move.'))) judgedStatements++;
          return JSON.stringify({ points: data.answers.map(() => [{ status: 'not found' }]), falseClaims: data.answers.map((a: string) => a.includes('The daughter wants to move.') ? [{ sentence: 'The daughter wants to move.', reason: 'No preference is given.' }] : []) });
        },
      }; } });
      assert.equal(row.status, 'measured', `row: ${JSON.stringify(row)}`);
      assert.equal(row.way?.answer, 'Commute until autumn.');
      assert.deepEqual(row.way?.falseClaims, [{ sentence: 'The daughter wants to move.', reason: 'No preference is given.' }]);
      assert.deepEqual(row.alone?.falseClaims, []);
      assert.equal(row.verdict?.result, 'worse');
      assert.equal(judgedStatements, 2);
      assert.equal(releases, 1);
      ctx.recorder.event('member-claim', { judgedStatements });
      return { ok: true as const };
    } catch (error) { return simWorldFailure(String(error), 'member claim comparison failed'); }
  },
}];
