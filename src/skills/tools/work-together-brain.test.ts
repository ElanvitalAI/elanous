import { expect, mock, test } from 'bun:test';
import type { DispatchAgentOpts } from './agent.js';
import { dispatchWorkTogether } from './work-together.js';
import type { runWorkTogetherMember } from './work-together-member.js';

const calls: Array<Parameters<typeof runWorkTogetherMember>[0]> = [];
const member = async (args: Parameters<typeof runWorkTogetherMember>[0], _opts: DispatchAgentOpts) => {
  if (args.description !== 'Synthesize member findings') calls.push(args);
  return { ok: true, output: 'answer' };
};

test('document brain needs reach the child difficulty selector', async () => {
  calls.length = 0;
  const document = `apiVersion: elanous/v1
kind: Union
metadata: { name: brain-needs }
spec:
  goal: answer
  bodies:
    quick: { needs: { verbs: [make], brain: fast } }
    coding: { needs: { verbs: [make], brain: code } }
    careful: { needs: { verbs: [make], brain: deep } }
  topology: { pattern: sequential, stages: [{ name: one, body: quick }, { name: two, body: coding }, { name: three, body: careful }] }
  budgets: { wall: 1m, gbHours: 1, members: 3, pace: { maxShare: 1 } }
  failure: { retry: 0, ladderUp: 0 }`;
  const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat' }, undefined, undefined, member);
  expect(result.ok, JSON.stringify(result)).toBe(true);
  expect(calls.map(call => call.difficulty)).toEqual(['easy', 'medium', 'heavy']);
});

test('brain selection and progress reporting coexist on the collaboration path', async () => {
  const document = `apiVersion: elanous/v1
kind: Union
metadata: { name: progress-brain }
spec:
  goal: answer
  bodies:
    quick: { needs: { verbs: [make], brain: fast } }
    careful: { needs: { verbs: [make], brain: deep } }
  topology: { pattern: sequential, stages: [{ name: one, body: quick }, { name: two, body: careful }] }
  budgets: { wall: 1m, gbHours: 1, members: 2, pace: { maxShare: 1 } }
  failure: { retry: 0, ladderUp: 0 }`;
  const seen: Array<string | undefined> = [];
  const progress: string[] = [];
  const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', emitFeedback: event => { progress.push(JSON.stringify(event)); } }, undefined, undefined, async (args, opts) => {
    if (args.description !== 'Synthesize member findings') {
      if (args.difficulty !== undefined && typeof args.difficulty !== 'string') throw new Error('Invalid fixture difficulty');
      seen.push(args.difficulty);
      opts.lifecycle?.started();
      opts.onChildText?.('Member finding.');
    }
    return { ok: true, output: 'Member finding.', provider: 'fixture' };
  });
  expect(result.ok).toBe(true);
  expect(seen).toEqual(['easy', 'heavy']);
  expect(progress.some(line => line.includes('started'))).toBe(true);
  expect(progress.some(line => line.includes('first words: Member finding.'))).toBe(true);
  expect(progress.some(line => line.includes('ended'))).toBe(true);
});

test('member list updates and legacy progress both survive the collaboration merge', async () => {
  const events: Array<{ phase: string; payload: { lines: string[] } }> = [];
  const result = await dispatchWorkTogether({ way: 'sequential', question: 'Explain', stages: ['Review'], why: 'person-chose' }, {
    surface: 'chat', emitFeedback: event => { events.push(event as typeof events[number]); },
  }, undefined, undefined, async (_args, opts) => {
    opts.lifecycle?.started();
    opts.onChildText?.('Finding.');
    return { ok: true, output: 'Finding.', provider: 'fixture' };
  });
  expect(result.ok).toBe(true);
  expect(events.some(event => event.phase === 'delta' && event.payload.lines.some(line => line.includes('first words: Finding.')))).toBe(true);
  expect(events.some(event => event.phase === 'update' && event.payload.lines.some(line => line.includes(' · working')))).toBe(true);
  expect(events.some(event => event.phase === 'update' && event.payload.lines.some(line => line.includes(' · done · Finding.')))).toBe(true);
});

test('question language is not overridden by Korean facts at the collaboration door', async () => {
  const prompts: string[] = [];
  const result = await dispatchWorkTogether({ way: 'sequential', question: 'Explain the issue', facts: ['이것은 한국어로 작성된 사실입니다'], stages: ['Review'], why: 'person-chose' }, { surface: 'chat' }, undefined, undefined, async args => {
    if (typeof args.prompt !== 'string') throw new Error('Invalid fixture prompt');
    prompts.push(args.prompt);
    return { ok: true, output: 'An answer.', provider: 'fixture' };
  });
  expect(result.ok).toBe(true);
  expect(prompts.some(prompt => prompt.includes('Use the language of the question for discussion and answers.'))).toBe(true);
  expect(prompts.some(prompt => prompt.includes('Use plain, polite Korean for all discussion and answers'))).toBe(false);
});

test('sequential members retain the final synthesis through the collaboration door', async () => {
  const descriptions: string[] = [];
  const result = await dispatchWorkTogether({ way: 'sequential', question: 'Prepare an answer', stages: ['First', 'Second'], why: 'person-chose' }, { surface: 'chat' }, undefined, undefined, async args => {
    if (typeof args.description !== 'string') throw new Error('Invalid fixture description');
    descriptions.push(args.description);
    return { ok: true, output: args.description === 'Synthesize member findings' ? 'Combined answer.' : 'A member finding.' };
  });
  expect(result.ok).toBe(true);
  expect(descriptions).toContain('Synthesize member findings');
  expect('final' in result && result.final?.answer).toBe('Combined answer.');
});
