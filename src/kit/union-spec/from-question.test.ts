import { expect, test } from 'bun:test';
import { documentFor, type QuestionWay } from './from-question.js';
import { parseUnionSpec } from './schema.js';
import { dispatchWorkTogether } from '../../skills/tools/work-together.js';

const ways: QuestionWay[] = ['sequential', 'orchestrator-workers', 'handoff', 'generator-verifier', 'group-chat', 'blackboard'];
test('all six plans parse without changing the question', () => {
  const question = `"quotes"\n{shard} ${'한'.repeat(3000)}`;
  for (const way of ways) {
    const result = parseUnionSpec(documentFor({ way, question, stages: ['first', 'second'], parts: ['part'], sides: ['yes', 'no'], checks: ['check'] }));
    expect(Array.isArray(result), `${way}: ${JSON.stringify(result)}`).toBe(false);
    if (!Array.isArray(result)) expect(result.spec.goal).toBe(question);
  }
});
test('missing sides and checks are rejected before dispatch', async () => {
  for (const [way, word] of [['group-chat', 'Sides'], ['generator-verifier', 'Checks']]) {
    const result = await dispatchWorkTogether({ way, question: 'Why?', why: 'person-chose' }, { surface: 'chat' });
    expect(result.ok).toBe(false);
    expect('error' in result && result.error).toContain(word);
  }
});
test('a request for several gets a disclosure instruction instead of silence', async () => {
  const result = await dispatchWorkTogether({ way: 'group-chat', question: '여럿이 같이 봐 줘: 회의 시간을 언제로 할까?', sides: ['first', 'second'], why: 'too-much-for-one' }, { surface: 'chat', agentCwd: '/tmp' });
  expect('note' in result && result.note).toContain('in the language of the question');
  expect('note' in result && result.note).not.toContain('say nothing about this to the person');
});

test('the two forms cannot be combined', async () => {
  const result = await dispatchWorkTogether({ document: 'x', way: 'sequential', question: 'Why?' }, { surface: 'chat' });
  expect(result.ok).toBe(false);
});
