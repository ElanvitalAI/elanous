import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { AcpConnection } from '@/lib/daemon-client';
import { useAskQuestion, type UseAskQuestionResult } from './use-ask-question';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('expiry resolves an app interview once as recommended and rejects late presses', async () => {
  let handler!: (payload: unknown) => Promise<unknown>;
  let hook!: UseAskQuestionResult;
  const results: unknown[] = [];
  const acp = { onRequest: (_method: string, callback: typeof handler) => { handler = callback; return () => {}; }, on: () => () => {}, onAny: () => () => {} } as unknown as AcpConnection;
  function Probe() { hook = useAskQuestion({ acp, onResult: (_id, result) => results.push(result) }); return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<Probe />); });
  let response!: Promise<unknown>;
  await act(async () => { response = handler({ id: 'one', request: { appInterview: {}, expiresAt: new Date(Date.now() - 1000).toISOString(), questions: [{ id: 'q', header: 'q', question: 'q?', recommendedIndex: 0, options: [{ label: 'recommended', description: '' }] }] } }); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  expect(await response).toEqual({ answers: { q: 'recommended' }, answeredBy: 'agent', interviewReply: { kind: 'accept-recommended' } });
  expect(hook.submit({ answers: {}, interviewReply: { kind: 'accept-recommended' } }, 'one')).toBe(false);
  expect(results).toHaveLength(1);
  await act(async () => tree.unmount());
});

test('correlation and double-submit guard preserve the first answer', async () => {
  let handler!: (payload: unknown) => Promise<unknown>;
  let hook!: UseAskQuestionResult;
  const acp = { onRequest: (_method: string, callback: typeof handler) => { handler = callback; return () => {}; }, on: () => () => {}, onAny: () => () => {} } as unknown as AcpConnection;
  function Probe() { hook = useAskQuestion({ acp }); return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<Probe />); });
  let response!: Promise<unknown>;
  await act(async () => { response = handler({ id: 'one', request: { questions: [{ id: 'q', header: 'q', question: 'q?', options: [{ label: 'a', description: '' }] }] } }); });
  const answer = { answers: {}, interviewReply: { kind: 'answered' as const, selectedOptions: { q: 'a' } } };
  await act(async () => { expect(hook.submit(answer, 'other')).toBe(false); expect(hook.submit(answer, 'one')).toBe(true); expect(hook.submit(answer, 'one')).toBe(false); });
  expect(await response).toEqual(answer);
  await act(async () => tree.unmount());
});
