// Exercise the shipped Quick page with a silent outside action service.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { DaemonContext } from '../components/providers/DaemonProvider';
import { QuickPage } from '../components/quick/QuickPage';

export async function checkQuickEmptyAnswer(): Promise<void> {
  const names = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const previous = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { search: '' }, localStorage: storage, addEventListener() {}, removeEventListener() {} } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { hidden: false, addEventListener() {}, removeEventListener() {} } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en-US', userAgent: 'phone' } });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  const calls: string[] = [];
  const client = { fetchResponse: async (path: string, init?: { body?: unknown }) => {
    const action = path === '/v1/actions/run' ? (JSON.parse(String(init?.body)) as { action?: string }).action ?? '' : ''; calls.push(action || path);
    if (path === '/v1/actions') return Response.json({ actions: [{ id: 'ask', title: { ko: '물어보기', en: 'Ask' }, kind: 'ask' }] });
    if (action === 'ask') return Response.json({ ok: true, said: '' });
    return Response.json({}, { status: 404 });
  } };
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
  let tree: ReactTestRenderer | undefined;
  try {
    await act(async () => { tree = create(createElement(AppRouterContext.Provider, { value: router }, createElement(DaemonContext.Provider, { value: { client } as never }, createElement(QuickPage)))); });
    const box = () => tree!.root.findByProps({ 'data-el': 'quick.box' });
    await act(async () => { box().props.onChange({ target: { value: 'A sentence I wrote' } }); });
    const button = tree!.root.findByProps({ 'data-typed': 'actions:ask' });
    await act(async () => { button.props.onClick(); await Promise.resolve(); });
    assert.equal(calls.filter(call => call === 'ask').length, 1, 'one press reaches the action door');
    assert.equal(box().props.value, 'A sentence I wrote', 'an empty answer leaves the submitted text in the field');
    assert.equal(tree!.root.findByProps({ 'data-el': 'quick.said' }).props.role, 'alert', 'an empty answer is shown as a failure');
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    for (const name of names) { const old = previous.get(name); if (old) Object.defineProperty(globalThis, name, old); else Reflect.deleteProperty(globalThis, name); }
  }
}
