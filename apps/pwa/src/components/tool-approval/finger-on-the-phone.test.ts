import { expect, test } from 'bun:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { AcpConnection, AcpRequestHandler } from '@/lib/daemon-client';
import { useToolApproval } from './use-tool-approval';
import { ToolApprovalSheet } from './ToolApprovalSheet';
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('inside the phone app that can sign the card offers one yes and no «always»; without the finger key it says the ways out; an old number is not worth a finger', async () => {
  const kept = ['window', 'document', 'navigator'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const), marks = new Set(['data-phone-app', 'data-phone-finger']), asked: unknown[] = [];
  const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  put('window', { webkit: { messageHandlers: { elanousPhone: { postMessage: (wish: unknown) => { asked.push(wish); } } } } }); put('document', { documentElement: { hasAttribute: (name: string) => marks.has(name) } });
  put('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)', language: 'ko' });
  try {
    const finger = { number: 'n1', answer: 'a-1', until: new Date(Date.now() - 1_000).toISOString(), text: 'Bash' }, acp = { onRequest: (_method: string, callback: AcpRequestHandler) => { ask = callback; return () => undefined; }, onState: () => () => undefined } as unknown as AcpConnection;
    let ask!: AcpRequestHandler, card!: ReturnType<typeof useToolApproval>, page!: ReactTestRenderer, answer!: Promise<unknown>;
    const Page = () => { card = useToolApproval({ acp, sessionId: 's1' }); return null; };
    await act(async () => { page = create(React.createElement(Page)); });
    act(() => { answer = Promise.resolve(ask({ sessionId: 's1', toolCall: { toolCallId: 'call-1', title: 'Bash', rawInput: { command: 'rm -r old' } }, options: [{ kind: 'allow_once', optionId: 'a-1' }, { kind: 'allow_always', optionId: 'a-all' }, { kind: 'reject_once', optionId: 'r-1' }], _meta: { elanousNeedsFinger: true, elanousFinger: finger } })); });
    for (const may of [true, false]) {
      if (!may) marks.delete('data-phone-finger');
      let sheet!: ReactTestRenderer; act(() => { sheet = create(React.createElement(ToolApprovalSheet, { request: card.pendingRequest!, receivedAt: Date.now(), onChoose: () => {}, onCancel: () => {} })); });
      const buttons = () => sheet.root.findAllByType('button').filter((node) => node.props['data-el'] !== 'tool-approval.more');
      act(() => { sheet.root.findByProps({ 'data-el': 'tool-approval.more' }).props.onClick(); }); expect(buttons().filter((button) => !button.props.disabled).map((button) => button.props.children)).toEqual(may ? ['하지 않기', '하기'] : ['하지 않기']);
      expect(JSON.stringify(sheet.toJSON()).includes('QR을 다시')).toBe(!may); await act(async () => { sheet.unmount(); });
    }
    marks.add('data-phone-finger');
    act(() => card.choose(card.pendingRequest!, 'allow_once'));
    expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'a-1' } }); expect(asked).toEqual([]); // the computer sends a new number
    // Several answers: the finger is for the one that was pressed, not for the first.
    const which = (more: object) => { act(() => { answer = Promise.resolve(ask({ sessionId: 's1', toolCall: { toolCallId: 'call-2', title: 'Bash', rawInput: { command: 'rm -r old' } }, options: [{ kind: 'allow_once', optionId: 'one', name: 'One' }, { kind: 'allow_once', optionId: 'two', name: 'Two' }, { kind: 'reject_once', optionId: 'no' }], _meta: { elanousNeedsFinger: true, ...more } })); }); };
    which({}); act(() => card.choose(card.pendingRequest!, 'allow_once', 'two')); expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'two' } });
    const next = { number: 'n2', answer: 'two', until: new Date(Date.now() + 60_000).toISOString(), text: 'Bash' };
    which({ elanousFinger: next }); expect(asked).toEqual([{ act: 'finger', ask: next }]);
    await act(async () => { (window as unknown as { elanousFinger(number: string, signature: string): void }).elanousFinger('n2', 'c2ln'); });
    expect(await answer).toEqual({ outcome: { outcome: 'selected', optionId: 'two' }, _meta: { elanousFinger: { number: 'n2', signature: 'c2ln' } } });
    await act(async () => { page.unmount(); });
  } finally { for (const [name, was] of kept) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); }
});
