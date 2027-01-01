import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '../providers/DaemonProvider';
import { MobileChatStatus } from './MobileChatStatus';

test('phone chat shows the glance, clears it and reports a lost computer', async () => {
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  let tick = () => {};
  let reply: { waits: number; runs?: number } | Error = { waits: 0 };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { setInterval: (fn: () => void) => { tick = fn; return 1; }, clearInterval: () => {}, addEventListener: () => {}, removeEventListener: () => {} } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} } });
  const client = { fetchJson: async () => { if (reply instanceof Error) throw reply; return reply; } };
  let tree: ReturnType<typeof create> | undefined;
  try {
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: '', token: '' } } as never }, createElement(MobileChatStatus, { minimal: true, title: 'Chat', menu: null, activity: { kind: 'loading' }, decisions: null }))); });
    expect(tree!.root.findAllByProps({ 'data-el': 'phone.now' }).length).toBe(0);
    reply = { waits: 2, runs: 3 };
    await act(async () => { tick(); });
    expect(JSON.stringify(tree!.toJSON())).toContain('Decisions 2');
    expect(JSON.stringify(tree!.toJSON())).toContain('Running 3');
    reply = { waits: 0 };
    await act(async () => { tick(); });
    expect(tree!.root.findAllByProps({ 'data-el': 'phone.now' }).length).toBe(0);
    reply = new Error('offline');
    await act(async () => { tick(); });
    expect(JSON.stringify(tree!.toJSON())).toContain('Cannot reach the computer');
  } finally {
    if (tree) await act(async () => tree!.unmount());
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globalThis, 'window');
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else Reflect.deleteProperty(globalThis, 'document');
  }
});
