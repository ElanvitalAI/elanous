import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { TableEditor } from './TableEditor';

test('the table editor formats the current table only when asked', async () => {
  const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  for (const [name, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  const host = window.document.getElementById('root') as unknown as HTMLElement;
  const root = createRoot(host);
  const lines = ['| Name | 값 |', '| --- | --- |', '| long | x |'];
  let output = [...lines];
  const props = (element: Element) => (element as unknown as Record<string, Record<string, (event: unknown) => void>>)[Object.keys(element).find((key) => key.startsWith('__reactProps'))!]!;
  try {
    await act(async () => { root.render(<TableEditor lines={lines} fixed={false} ports={{}} words={(word) => word} hold={() => {}} history={() => {}} leave={() => {}} change={(build) => { for (const edit of build(lines)) output[edit.line] = output[edit.line]!.slice(0, edit.from) + edit.text + output[edit.line]!.slice(edit.to); }} />); });
    const format = [...host.querySelectorAll('button')].find((element) => element.textContent === 'Align table');
    expect(format).toBeDefined();
    expect(output).toEqual(['| Name | 값 |', '| --- | --- |', '| long | x |']);
    await act(async () => { props(format!).onClick!({}); });
    expect(output).toEqual(['| Name | 값  |', '| ---- | --- |', '| long | x   |']);
    const invalid = ['| A | B |', '| --- | --- |', '| short |'];
    let changes = 0;
    await act(async () => { root.render(<TableEditor lines={invalid} fixed={false} ports={{}} words={(word) => word} hold={() => {}} history={() => {}} leave={() => {}} change={(build) => { build(invalid); changes++; }} />); });
    const invalidFormat = [...host.querySelectorAll('button')].find((element) => element.textContent === 'Align table')!;
    await act(async () => { props(invalidFormat).onClick!({}); });
    expect(changes).toBe(0);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('This table cannot be aligned. Check that every row has the same number of cells.');
    await act(async () => { root.render(<TableEditor lines={invalid} fixed={true} ports={{}} words={(word) => word} hold={() => {}} history={() => {}} leave={() => {}} change={() => { throw new Error('read-only table changed'); }} />); });
    expect([...host.querySelectorAll('button')].some((element) => element.textContent === 'Align table')).toBe(false);
  } finally {
    await act(async () => { root.unmount(); });
    for (const [name, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete (globalThis as Record<string, unknown>)[name]; }
  }
});
