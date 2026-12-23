import { describe, expect, test } from 'bun:test';
import { nextState, type OneLineState } from './one-line-flow';

describe('one line flow', () => {
  test('moves from a line through two choices to a link', () => {
    const working = nextState({ at: 'idle' }, { kind: 'start' });
    expect(working).toEqual({ at: 'working', step: 'Planning' });
    expect(nextState(working, { kind: 'progress', step: 'Reviewing' })).toEqual({ at: 'working', step: 'Reviewing' });
    const compare = nextState(working, { kind: 'compare', runId: 'run-1', options: [
      { id: 'a', title: 'First', preview: 'First preview' },
      { id: 'b', title: 'Second', preview: 'Second preview' },
    ] });
    expect(compare).toEqual({ at: 'compare', runId: 'run-1', options: [
      { id: 'a', title: 'First', preview: 'First preview' },
      { id: 'b', title: 'Second', preview: 'Second preview' },
    ] });
    const chosen = nextState(compare, { kind: 'choose', id: 'b' });
    expect(chosen).toEqual({ at: 'working', step: 'Preparing your link' });
    expect(nextState(chosen, { kind: 'link', url: '/preview/1', endsAt: 'tomorrow' })).toEqual({ at: 'link', url: '/preview/1', endsAt: 'tomorrow' });
  });

  test('reports failures and incomplete results rather than declaring success', () => {
    const working: OneLineState = { at: 'working', step: 'Making versions' };
    expect(nextState(working, { kind: 'failure', what: 'Could not make versions.', next: 'Try again.' })).toEqual({ at: 'needs-human', what: 'Could not make versions.', next: 'Try again.' });
    expect(nextState(working, { kind: 'compare', runId: 'run-1', options: [] })).toEqual({ at: 'needs-human', what: 'The response was incomplete.', next: 'Try again or check the run.' });
    expect(nextState(working, { kind: 'link', url: '/preview/1' }).at).toBe('needs-human');
    expect(nextState(working, { kind: 'unknown' })).toEqual(working);
  });
});
