import assert from 'node:assert/strict';
import { createPersonNotes } from '../../../kit/union-spec/person-note.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const doc = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'notes' }, spec: {
  goal: 'Choose a contract', bodies: { maker: { needs: { verbs: ['research'] } }, checker: { needs: { verbs: ['verify'] } } }, failure: { retry: 0 },
  topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' },
} });
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-CHANGE-THE-QUESTION-MIDWAY', title: 'Notes reach later debate turns', async run(ctx) {
  try {
    const notes: string[] = [], prompts: string[] = [];
    const result = await runUnionDocument(doc, { now: () => 0, record() {}, notes: () => notes, async launch({ task }) {
      prompts.push(task.prompt);
      if (prompts.length === 2) notes.push('계약은 1년도 된다');
      return { ok: true, output: JSON.stringify({ answer: 'member statement', newFacts: ['member fact'], ...(prompts.length === 3 ? { decision: { choice: 'One year is possible: 계약은 1년도 된다', evidence: 'person note', openDoubt: 'confirmation' } } : {}) }) };
    } });
    assert.equal(prompts.length, 3, `expected 3 turns, observed ${prompts.length}`);
    assert.ok(!prompts[1]!.includes('계약은 1년도 된다'), `expected note absent before submission, observed ${prompts[1]}`);
    assert.ok(prompts[2]!.includes('PERSON NOTES: ["계약은 1년도 된다"]'), `expected the note on the later turn, observed ${prompts[2]}`);
    assert.ok(prompts[2]!.includes('Person notes are newer than member statements'), `expected person notes prioritized, observed ${prompts[2]}`);
    assert.equal(result.record.debate?.decision?.choice, 'One year is possible: 계약은 1년도 된다');
    const lateNotes = createPersonNotes();
    let lateTurns = 0;
    const late = await runUnionDocument(doc.replace('"maxTurns":6', '"maxTurns":3'), { now: () => 0, record() {}, notes: lateNotes.notes, async launch() {
      lateTurns++;
      if (lateTurns === 3) lateNotes.add('late fact');
      return { ok: true, output: JSON.stringify({ answer: 'position', newFacts: ['fact'], decision: { choice: 'old', evidence: 'fact', openDoubt: 'doubt' } }) };
    } });
    assert.equal(late.record.endReason, 'failed', `expected stale decision rejected, observed ${JSON.stringify(late.record)}`);
    assert.ok(late.final?.open.some(s => s.includes('running again')), `expected rerun notice, observed ${JSON.stringify(late.final)}`);
    assert.deepEqual(lateNotes.notes(), ['late fact'], `expected late note retained, observed ${JSON.stringify(lateNotes.notes())}`);
    const person = createPersonNotes();
    const boardDoc = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'board-notes' }, spec: {
      goal: 'Choose a contract', bodies: { maker: { needs: { verbs: ['research'] } } }, failure: { retry: 0 },
      budgets: { wall: '10s', members: 1, gbHours: 1, pace: { maxShare: 1 } },
      topology: { pattern: 'blackboard', tasks: [{ name: 'first' }, { name: 'second', waitsFor: ['first'] }, { name: 'third', waitsFor: ['second'] }], workers: [{ name: 'worker', body: 'maker' }], claimFor: '5s' },
    } });
    const boardPrompts: string[] = [];
    const board = await runUnionDocument(boardDoc, { now: () => 0, record() {}, notes: person.notes, async launch({ task }) {
      boardPrompts.push(task.prompt);
      if (task.taskId === 'board-3-1') person.add('Compare one-year contracts instead');
      if (task.taskId === 'board-2-2') return { ok: false, output: '' };
      return { ok: true, output: JSON.stringify({ answer: task.taskId, shared: [] }) };
    } });
    assert.ok(board.record.board?.before?.first, `expected first old result marked, observed ${JSON.stringify(board.record.board)}`);
    assert.ok(board.record.board?.before?.second, `expected second old result marked, observed ${JSON.stringify(board.record.board)}`);
    assert.ok(boardPrompts.some(p => p.includes('PERSON NOTES: ["Compare one-year contracts instead"]')), `expected note on later board task, observed ${JSON.stringify(boardPrompts)}`);
    assert.ok(board.final?.open.some(s => s.includes('second') && s.includes('not done again')), `expected second not redone in final answer, observed ${JSON.stringify(board.final)}`);
    ctx.recorder.event('debate-note', { turns: prompts.length });
    return { ok: true as const };
  } catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'debate note propagation failed'); }
} }];
