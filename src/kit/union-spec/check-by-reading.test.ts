import { expect, test } from 'bun:test';
import { checkByReading } from './check-by-reading.js';

const body = { needs: { verbs: ['research'] } };
const checks = ['one', 'two'];
test('one fresh reading covers a round and another round reads again', async () => {
  let calls = 0;
  const check = checkByReading('source date', checks, body, async ({ task }) => { calls++; return { ok: true, output: JSON.stringify({ checks: task.taskId === 'reading-substance' ? [{ check: 'one', status: 'substantive', quote: 'draft' }] : [{ check: 'one', status: 'passed', quote: 'draft' }, { check: 'two', status: 'failed', quote: 'date' }] }) }; });
  expect(await check('one', 'draft')).toEqual({ status: 'passed', evidence: 'draft' });
  expect(await check('two', 'draft')).toEqual({ status: 'failed', evidence: 'date' });
  expect(calls).toBe(2);
  await check('one', 'draft');
  expect(calls).toBe(4);
});
test('a passing verdict for a repeated demand is not substantive evidence', async () => {
  const demand = '14. 매주 백업 복원 시험을 실시할 것';
  const check = checkByReading(`요구사항:\n${demand}`, ['14번 요구에 구체적으로 응답하거나 미충족을 명시'], body, async () => ({ ok: true, output: JSON.stringify({ checks: [{ check: '14번 요구에 구체적으로 응답하거나 미충족을 명시', status: 'passed', quote: demand }] }) }));
  expect((await check('14번 요구에 구체적으로 응답하거나 미충족을 명시', demand)).status).toBe('not checked');
});
test('a paraphrased demand needs an independent substantive-answer check', async () => {
  const name = '14번 요구에 구체적으로 응답하거나 미충족을 명시';
  const paraphrase = '14. 매주 백업을 복원하여 시험해야 합니다.';
  const requests: string[] = [];
  const check = checkByReading('14. 매주 백업 복원 시험을 실시할 것', [name], body, async ({ task }) => {
    requests.push(task.taskId);
    return { ok: true, output: JSON.stringify({ checks: [{ check: name, status: task.taskId === 'reading-check' ? 'passed' : 'restates', quote: paraphrase }] }) };
  });
  expect((await check(name, paraphrase)).status).toBe('not checked');
  expect(requests).toEqual(['reading-check', 'reading-substance']);
});
test('substantive source facts may be quoted in the answer', async () => {
  const quote = 'The total is $500.';
  const check = checkByReading(quote, ['total'], body, async ({ task }) => ({ ok: true, output: JSON.stringify({ checks: [{ check: 'total', status: task.taskId === 'reading-check' ? 'passed' : 'substantive', quote }] }) }));
  expect(await check('total', quote)).toEqual({ status: 'passed', evidence: quote });
});
test('an unavailable or invalid substance review cannot pass', async () => {
  for (const response of ['', 'broken', JSON.stringify({ checks: [{ check: 'one', status: 'substantive', quote: 'invented' }] }), JSON.stringify({ checks: [{ check: 'one', status: 'uncertain', quote: 'draft' }] }), JSON.stringify({ checks: [{ check: 'one', status: 'substantive', quote: 'draft' }, { check: 'one', status: 'substantive', quote: 'draft' }] })]) {
    const check = checkByReading('source', ['one'], body, async ({ task }) => ({ ok: true, output: task.taskId === 'reading-check' ? JSON.stringify({ checks: [{ check: 'one', status: 'passed', quote: 'draft' }] }) : response }));
    expect((await check('one', 'draft')).status).toBe('not checked');
  }
  const check = checkByReading('source', ['one'], body, async ({ task }) => {
    if (task.taskId === 'reading-substance') throw new Error('offline');
    return { ok: true, output: JSON.stringify({ checks: [{ check: 'one', status: 'passed', quote: 'draft' }] }) };
  });
  expect((await check('one', 'draft')).status).toBe('not checked');
});
test('broken, unavailable, unknown, empty and invented answers never pass', async () => {
  for (const answer of ['', 'broken', '{"checks":[{"check":"one","status":"unknown","quote":"draft"}]}', '{"checks":[{"check":"one","status":"passed","quote":"invented"}]}', '{"checks":[{"check":"one","status":"passed","quote":""}]}']) {
    const check = checkByReading('source', checks, body, async () => ({ ok: true, output: answer }));
    expect((await check('one', 'draft')).status).toBe('not checked');
  }
  const check = checkByReading('source', checks, body, async () => { throw new Error('offline'); });
  expect((await check('one', 'draft')).status).toBe('not checked');
});
