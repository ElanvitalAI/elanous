import { afterEach, describe, expect, test } from 'bun:test';
import { setAskUserQuestionResolver } from '../../ask-user-question/tool.js';
import type { AskUserQuestionResult } from '../../ask-user-question/types.js';
import { buildBoundedInterviewCard, runBoundedInterview } from './bounded-interview.js';
import { currentInterviewSurface, withInterviewSession } from './interview-surface.js';

const card = buildBoundedInterviewCard({ ask: 'Build a calendar', questions: [], assumptions: [
  { statement: 'Form: file', source: 'assumed', why: 'One file holds records.', leaveWhen: 'More computers must write.' },
] });
afterEach(() => setAskUserQuestionResolver(null));

describe('session-bound interview surface', () => {
  test('shows the reason and condition and records an accepted default', async () => {
    let shown = '';
    setAskUserQuestionResolver(async (req, ctx) => {
      expect(ctx?.sessionId).toBe('session-one'); shown = req.questions[0]!.question;
      return { answers: { assumptions: 'Accept assumptions' } };
    });
    const result = await withInterviewSession('session-one', () => runBoundedInterview({ ask: 'Build a calendar', card, ...currentInterviewSurface() }));
    expect(shown).toContain('Why: One file holds records.');
    expect(shown).toContain('Change it when: More computers must write.');
    expect(result.outcome).toBe('accept-recommended');
  });
  test('preserves assumption reasons alongside an explicit audience', async () => {
    const ask = 'Build a calendar only for me';
    const explicitCard = buildBoundedInterviewCard({ ask, assumptions: [
      { statement: 'Form: file', source: 'assumed', why: 'One file holds records.', leaveWhen: 'More computers must write.' },
    ] });
    const result = await runBoundedInterview({ ask, card: explicitCard, skip: true });
    expect(result.card.assumptions).toEqual([
      { id: 'a1', statement: 'assumed: Form: file', source: 'assumed', why: 'One file holds records.', leaveWhen: 'More computers must write.' },
      { id: 'a2', statement: 'user: Only me', source: 'user' },
    ]);
    expect(result.selections.audience).toBe('self');
    expect(result.selectionSources.audience).toBe('user');
  });
  test('applies a human edit without the rule reason', async () => {
    setAskUserQuestionResolver(async () => ({ answers: { assumptions: 'Other' }, otherText: { assumptions: 'a1=Use a shared database' } }));
    const result = await withInterviewSession('session-two', () => runBoundedInterview({ ask: 'Build a calendar', card, ...currentInterviewSurface() }));
    expect(result.card.assumptions[0]).toEqual({ id: 'a1', statement: 'user: Use a shared database', source: 'user' });
    expect(result.resolvedAssumptions[0]?.statement).toBe('user: Use a shared database');
  });
  test('refuses cancelled, missing and invalid edits', async () => {
    const results: AskUserQuestionResult[] = [{ answers: {}, cancelled: true }, { answers: { assumptions: 'Other' }, otherText: { assumptions: 'a2=wrong' } }];
    for (const result of results) {
      setAskUserQuestionResolver(async () => result);
      await expect(withInterviewSession('session-three', () => runBoundedInterview({ ask: 'Build a calendar', card, ...currentInterviewSurface() }))).rejects.toThrow();
    }
  });
  test('keeps explicit request answers while applying a session edit', async () => {
    const ask = 'Build a calendar only for me without payments';
    const explicitCard = buildBoundedInterviewCard({ ask, assumptions: [
      { statement: 'Form: file', source: 'assumed', why: 'One file holds records.', leaveWhen: 'More computers must write.' },
    ] });
    setAskUserQuestionResolver(async () => ({ answers: { assumptions: 'Other' }, otherText: { assumptions: 'a1=Use a shared database' } }));
    const result = await withInterviewSession('session-explicit', () => runBoundedInterview({ ask, card: explicitCard, ...currentInterviewSurface() }));
    expect(result.outcome).toBe('answered');
    expect(result.selections.audience).toBe('self');
    expect(result.selections.money).toBe('no');
    expect(result.card.assumptions[0]).toEqual({ id: 'a1', statement: 'user: Use a shared database', source: 'user' });
    expect(result.resolvedAssumptions[0]).toEqual({ statement: 'user: Use a shared database', source: 'user' });
  });
  test('recognizes only-for-me wording through the bounded path', async () => {
    const ask = 'Build a calendar only for me without payments';
    const explicitCard = buildBoundedInterviewCard({ ask, assumptions: [] });
    const result = await runBoundedInterview({ ask, card: explicitCard, askUser: async () => ({ kind: 'accept-recommended' }) });
    expect(result.selections.audience).toBe('self');
    expect(result.selections.payments).toBe('no');
    expect(result.selectionSources.audience).toBe('user');
  });
  test('rejects an unknown reply when the session card hides questions', async () => {
    await expect(runBoundedInterview({ ask: 'Build a calendar', card, questions: [],
      askUser: async () => ({ kind: 'unknown' } as never) })).rejects.toThrow('Invalid interview reply');
  });
  test('keeps two concurrent sessions separate', async () => {
    const seen: string[] = [];
    // Let both session callbacks overlap; source: #63003.
    setAskUserQuestionResolver(async (_req, ctx) => { await Bun.sleep(2); seen.push(ctx!.sessionId!); return { answers: { assumptions: 'Accept assumptions' } }; });
    await Promise.all(['first', 'second'].map(id => withInterviewSession(id, () => runBoundedInterview({ ask: 'Build a calendar', card, ...currentInterviewSurface() }))));
    expect(seen.sort()).toEqual(['first', 'second']);
    expect(currentInterviewSurface()).toBeUndefined();
  });
});
