import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { InlineDecisionCard } from './InlineDecisionCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const card = { id: 'known', title: 'Approve', background: ['Fictional delay.'], options: [{ id: 'yes', label: 'Yes' }],
  recommendation: { option: 'yes', why: 'Faster' }, deadline: '2026-12-09T18:00:00+09:00' };

async function mount(known: boolean) {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  const client = { fetchResponse: async (path: string, init?: RequestInit) => {
    calls.push({ path, init });
    return new Response(init?.method === 'POST' ? '{}' : JSON.stringify({ decisions: known ? [{ ...card, situation: '' }] : [] }));
  } } as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'chat', setSessionId: () => {}, setConfig: () => {} };
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon}><InlineDecisionCard card={card} /></DaemonContext.Provider>); });
  await act(async () => { tree!.root.findByType('button').props.onClick(); tree!.root.findByType('button').props.onClick(); });
  return { calls, status: tree!.root.findByProps({ role: 'status' }).children.join(''), choice: tree!.root.findByProps({ 'data-elanous-inline-decision': '' }).props['data-chat-choice'] };
}

test('ledger-known id uses the existing decide path exactly once', async () => {
  const { calls, status } = await mount(true);
  expect(calls.filter(call => call.init?.method === 'POST').map(call => call.path)).toEqual(['/v1/decisions/known/decide']);
  expect(status).toBe('Recorded in decisions');
});

test('unknown id records only in this chat', async () => {
  const { calls, status, choice } = await mount(false);
  expect(calls.filter(call => call.init?.method === 'POST')).toEqual([]);
  expect(status).toBe('Recorded in this chat');
  expect(choice).toBe('yes');
});

test('a decision with no recommendation renders as a card with no Recommended mark (null and skipped forms)', async () => {
  const { parseDecisionJson } = await import('@/lib/rich-widgets');
  const base = { title: 'AI-B GPU budget', background: ['GPU 140%'], options: [{ id: 'a', label: 'Approve' }, { id: 'b', label: 'Hold' }], deadline: '2026-12-09T18:00:00+09:00' };
  for (const recommendation of [null, { skipped: true, reason: 'No pick in the sheet' }]) {
    const parsed = parseDecisionJson(JSON.stringify({ ...base, recommendation }));
    expect(parsed).not.toBeNull();
    await act(async () => { tree = create(<InlineDecisionCard card={parsed!} />); });
    expect(tree!.root.findAllByProps({ 'data-decision-card': parsed!.title })).not.toEqual([]);
    expect(JSON.stringify(tree!.toJSON())).not.toContain('Recommended');
    await act(async () => tree!.unmount()); tree = undefined;
  }
});

test('a malformed recommendation never throws and is rejected', async () => {
  const { parseDecisionJson } = await import('@/lib/rich-widgets');
  const base = { title: 'x', background: [], options: [{ id: 'a', label: 'A' }], deadline: '2026-12-09T18:00:00+09:00' };
  for (const recommendation of ['a', 3, true, [], { skipped: false, option: 'zzz', why: 'no such option' }, { option: 'zzz', why: 'no such option' }]) {
    expect(() => parseDecisionJson(JSON.stringify({ ...base, recommendation }))).not.toThrow();
    expect(parseDecisionJson(JSON.stringify({ ...base, recommendation }))).toBeNull();
  }
});
