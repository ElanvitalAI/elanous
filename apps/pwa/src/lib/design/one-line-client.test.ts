import { describe, expect, test } from 'bun:test';
import { runOneLine, type OneLineClient } from './one-line-client';

const options = [{ id: 'a', title: 'First', preview: 'A' }, { id: 'b', title: 'Second', preview: 'B' }];
const settings = () => ({ signal: new AbortController().signal, pollMs: 0, giveUpMs: 30 });
describe('one line client', () => {
  test('shows progress and two versions', async () => {
    let reads = 0;
    const client: OneLineClient = { start: async () => ({ runId: 'r' }), state: async () => ++reads === 1 ? { kind: 'progress', step: 'Drawing' } : { kind: 'compare', runId: 'r', options } };
    const seen: unknown[] = [];
    expect(await runOneLine('hello', client, s => seen.push(s), settings())).toEqual({ at: 'compare', runId: 'r', options });
    expect(seen).toEqual([{ at: 'working', step: 'Planning' }, { at: 'working', step: 'Drawing' }, { at: 'compare', runId: 'r', options }]);
  });
  test('resumes without starting and shows link', async () => {
    const client: OneLineClient = { start: async () => { throw Error('must not start'); }, state: async () => ({ kind: 'link', url: '/share', endsAt: 'tomorrow' }) };
    expect(await runOneLine('', client, () => {}, { ...settings(), resume: 'r' })).toEqual({ at: 'link', url: '/share', endsAt: 'tomorrow' });
  });
  test('unknown action is not ready', async () => {
    const client: OneLineClient = { start: async () => { throw Error('unknown action'); }, state: async () => ({ kind: 'progress' }) };
    expect(await runOneLine('x', client, () => {}, settings())).toEqual({ at: 'needs-human', what: 'Making two versions is not ready on this computer yet', next: 'Try again after updating the app.' });
  });
  test('an unknown-action failure also says not ready', async () => {
    const client: OneLineClient = { start: async () => ({ runId: 'r' }), state: async () => ({ kind: 'failure', what: 'unknown-action' }) };
    expect(await runOneLine('x', client, () => {}, settings())).toEqual({ at: 'needs-human', what: 'Making two versions is not ready on this computer yet', next: 'Try again after updating the app.' });
  });
  test('a hung read ends and unknown events fail closed', async () => {
    const client: OneLineClient = { start: async () => ({ runId: 'r' }), state: async () => new Promise(() => {}) };
    expect(await runOneLine('x', client, () => {}, settings())).toEqual({ at: 'needs-human', what: 'Making two versions took too long.', next: 'Try again or check the run.' });
    client.state = async () => ({ kind: 'mystery' });
    expect(await runOneLine('x', client, () => {}, settings())).toEqual({ at: 'needs-human', what: 'Making two versions could not finish.', next: 'Try again or check the run.' });
  });
});
