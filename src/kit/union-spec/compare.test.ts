import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { compareQuestion, decideCompare, parseCompareQuestion } from './compare.js';

const side = (pointsFound: number, wrong: number, minutes: number): Parameters<typeof decideCompare>[0] => ({ status: 'done', answer: 'x', minutes, waitingMinutes: 'not known', turns: 1, subscriptions: [], tokens: 'not known', pointsFound, pointsOf: 4, falseClaims: Array.from({ length: wrong }, () => ({ sentence: 's', reason: 'r' })) });

test('medicine comparison runs its independent reading check before the verifier', async () => {
  const question = parseCompareQuestion(readFileSync('docs/evidence/six-ways/asked-medicine-table/question.yaml', 'utf8'));
  const tasks: string[] = [];
  const row = await compareQuestion(question, {
    now: () => 0, random: () => 0,
    reserve: async () => ({
      release() {},
      async launch({ task }) {
        tasks.push(task.taskId);
        if (task.taskId === 'compare-alone') return { ok: true, output: '가람정' };
        if (task.taskId === 'reading-check') return { ok: true, output: JSON.stringify({ checks: [{ check: '각 약 봉투 줄과 표의 모든 내용을 비교', status: 'passed', quote: '가람정' }] }) };
        if (task.taskId === 'reading-substance') return { ok: true, output: JSON.stringify({ checks: [{ check: '각 약 봉투 줄과 표의 모든 내용을 비교', status: 'substantive', quote: '가람정' }] }) };
        const prompt = JSON.parse(task.prompt);
        if (prompt.role) return { ok: true, output: '{"pass":true}' };
        return { ok: true, output: '가람정' };
      },
      async judge() { return ''; },
    }),
  });
  expect(row.way?.status).toBe('done');
  expect(tasks).toContain('reading-check');
});

test('a failed reading sends the medicine draft back before the verifier', async () => {
  const question = parseCompareQuestion(readFileSync('docs/evidence/six-ways/asked-medicine-table/question.yaml', 'utf8'));
  const drafts: string[] = [];
  const checks: string[] = [];
  const events: string[] = [];
  const row = await compareQuestion(question, {
    now: () => 0, random: () => 0,
    reserve: async () => ({
      release() {},
      async launch({ task }) {
        if (task.taskId === 'compare-alone') return { ok: true, output: 'single answer' };
        const prompt = JSON.parse(task.taskId === 'reading-check' || task.taskId === 'reading-substance' ? task.prompt.slice(0, task.prompt.lastIndexOf('}') + 1) : task.prompt);
        if (task.taskId === 'reading-substance') { events.push('substance'); return { ok: true, output: JSON.stringify({ checks: [{ check: '각 약 봉투 줄과 표의 모든 내용을 비교', status: 'substantive', quote: prompt.draft }] }) }; }
        if (task.taskId === 'reading-check') {
          events.push('read');
          checks.push(prompt.draft);
          const failed = prompt.draft === '가람정: 오전 8시';
          return { ok: true, output: JSON.stringify({ checks: [{ check: '각 약 봉투 줄과 표의 모든 내용을 비교', status: failed ? 'failed' : 'passed', quote: prompt.draft }] }) };
        }
        if (prompt.role) { events.push('verify'); return { ok: true, output: '{"pass":true}' }; }
        events.push('make');
        drafts.push(prompt.previousResult);
        return { ok: true, output: drafts.length === 1 ? '가람정: 오전 8시' : '가람정: 오전 7시' };
      },
      async judge() { return ''; },
    }),
  });
  expect(events).toEqual(['make', 'read', 'make', 'read', 'substance', 'verify']);
  expect(drafts).toEqual(['', '가람정: 오전 8시']);
  expect(checks).toEqual(['가람정: 오전 8시', '가람정: 오전 7시']);
  expect(row.way?.status).toBe('done');
});

test('group comparison keeps statements from fenced debate answers', async () => {
  const question = parseCompareQuestion(readFileSync('docs/evidence/six-ways/asked-medicine-table/question.yaml', 'utf8'));
  // source: 내부 문서 `UNION-SPEC` — allow both members and a chair decision.
  question.way.spec.topology = { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 6, decide: 'evidence' };
  let turns = 0;
  const row = await compareQuestion(question, {
    now: () => 0, random: () => 0,
    reserve: async () => ({
      release() {},
      async launch({ task }) {
        if (task.taskId === 'compare-alone') return { ok: true, output: 'single answer' };
        turns++;
        const output = turns === 3
          ? { answer: 'final position', newFacts: [], decision: { choice: 'final position', evidence: 'evidence', openDoubt: 'doubt' } }
          : { answer: 'discussion', newFacts: [turns === 1 ? 'first fact' : 'second fact'] };
        return { ok: true, output: `\`\`\`json\n${JSON.stringify(output)}\n\`\`\`` };
      },
      async judge() { return ''; },
    }),
  });
  expect(row.way?.status).toBe('done');
  expect(row.way?.statements).toEqual(['discussion', 'first fact', 'discussion', 'second fact', 'final position']);
  expect(row.verdict).toBeNull();
});

test('points less false claims decide, never minutes or the unknown waiting', () => {
  expect(decideCompare(side(4, 0, 9), side(3, 0, 1))).toBe('better');
  expect(decideCompare(side(4, 2, 1), side(3, 0, 9))).toBe('worse');
  expect(decideCompare(side(3, 0, 2), side(3, 0, 0.5))).toBe('equal');
  expect(decideCompare(side(3, 0, 0.5), side(3, 0, 2))).toBe('equal');
  expect(decideCompare(side(3, 1, 0.52), side(2, 0, 0.5))).toBe('equal');
});

test('a failed blind judge leaves the comparison unjudged, not measured', async () => {
  const q = parseCompareQuestion(`question: What happened?
facts: The database stopped first.
points: [Identifies the earliest event]
way:
  apiVersion: elanous/v1
  kind: Union
  metadata: { name: comparison }
  spec:
    goal: answer the question
    bodies: { reader: { needs: { verbs: [research] } } }
    topology: { pattern: sequential, stages: [{ name: read, body: reader }] }
    budgets: { wall: 1m, gbHours: 1, members: 1, pace: { maxShare: 1 } }
    failure: { retry: 0, ladderUp: 0 }
`);
  const row = await compareQuestion(q, {
    now: Date.now, random: () => 0.5,
    reserve: async () => ({
      launch: async () => ({ ok: true, output: 'The database stopped first.', ran: { on: 'here', body: ['subscription'] } }),
      judge: async () => { throw new Error('judge unavailable'); },
      release() {},
    }),
  });
  expect(row).toMatchObject({ status: 'unjudged', verdict: null, way: { status: 'done', falseClaims: 'not known' }, alone: { status: 'done', falseClaims: 'not known' } });
});
