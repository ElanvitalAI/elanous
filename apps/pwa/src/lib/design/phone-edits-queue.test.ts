/// <reference types="bun" />
import { afterEach, expect, test } from 'bun:test';
import * as React from 'react';
import { createReactHookHarness } from '../testing/react-hook-harness';
import { useMarkdownFile, type MarkdownFilePort } from '../../components/markdown/use-markdown-file';
import { phoneQueuePersistence, usePhoneEditsQueue } from './phone-edits-queue';
import { keepDraft } from './doc-drafts';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow); else Reflect.deleteProperty(globalThis, 'window');
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator); else Reflect.deleteProperty(globalThis, 'navigator');
});

test('an offline submission is kept and retried with its original version on reconnect', async () => {
  const events = new EventTarget();
  const connection = { onLine: false };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: connection });
  let file = 'First paragraph.\n\nA wrong word.\n\nLast paragraph.\n';
  let draft: { text: string; version: string } | null = null;
  const writes: Array<[string, string | number | undefined]> = [];
  const port: MarkdownFilePort = {
    read: async () => ({ ok: true, text: file, version: 'v1' }),
    write: async (text, version) => { writes.push([text, version]); file = text; return { ok: true, version: 'v2' }; },
    draft: { read: () => draft, keep: (text, version) => { draft = { text, version }; return true; }, drop: () => { draft = null; } },
  };
  const harness = createReactHookHarness(React);
  let submit!: () => Promise<boolean>;
  let touched!: () => void;
  function Screen() {
    const editor = useMarkdownFile(port);
    submit = usePhoneEditsQueue(true, port, editor.store, editor.keep);
    touched = editor.touched;
    editor.now.current = () => 'First paragraph.\n\nA right word.\n\nLast paragraph.\n';
    return null;
  }
  try {
    harness.render(Screen);
    await harness.settle();
    harness.act(touched);
    expect(await submit()).toBe(false);
    expect<{ text: string; version: string } | null>(draft).toEqual({ text: 'First paragraph.\n\nA right word.\n\nLast paragraph.\n', version: 'v1' });
    expect(writes).toEqual([]);
    connection.onLine = true;
    events.dispatchEvent(new Event('online'));
    await harness.settle();
    expect(writes).toEqual([['First paragraph.\n\nA right word.\n\nLast paragraph.\n', 'v1']]);
    expect(file).toBe('First paragraph.\n\nA right word.\n\nLast paragraph.\n');
    expect(draft).toBeNull();
    events.dispatchEvent(new Event('online'));
    await harness.settle();
    expect(writes).toHaveLength(1);
  } finally { harness.unmount(); }
});

test('a queued edit meeting a newer file preserves both and reports a conflict', async () => {
  const events = new EventTarget();
  const connection = { onLine: false };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: connection });
  let file = 'First.\n\nWrong word.\n\nLast.\n';
  let version = 'v1';
  let draft: { text: string; version: string } | null = null;
  const writes: Array<[string, string | number | undefined]> = [];
  const port: MarkdownFilePort = {
    read: async () => ({ ok: true, text: file, version }),
    write: async (text, basedOn) => {
      writes.push([text, basedOn]);
      if (basedOn !== version) return { ok: false, reason: 'changed' };
      file = text;
      return { ok: true, version };
    },
    draft: { read: () => draft, keep: (text, basedOn) => { draft = { text, version: basedOn }; return true; }, drop: () => { draft = null; } },
  };
  const harness = createReactHookHarness(React);
  let submit!: () => Promise<boolean>, touched!: () => void;
  let state = '';
  function Screen() {
    const editor = useMarkdownFile(port);
    submit = usePhoneEditsQueue(true, port, editor.store, editor.keep);
    touched = editor.touched;
    state = editor.save;
    editor.now.current = () => 'First.\n\nRight word.\n\nLast.\n';
    return null;
  }
  try {
    harness.render(Screen);
    await harness.settle();
    harness.act(touched);
    expect(await submit()).toBe(false);
    file = 'First.\n\nAnother person changed this.\n\nLast.\n';
    version = 'v2';
    connection.onLine = true;
    events.dispatchEvent(new Event('online'));
    await harness.settle();
    expect(writes).toEqual([['First.\n\nRight word.\n\nLast.\n', 'v1']]);
    expect(file).toBe('First.\n\nAnother person changed this.\n\nLast.\n');
    expect<{ text: string; version: string } | null>(draft).toEqual({ text: 'First.\n\nRight word.\n\nLast.\n', version: 'v1' });
    expect(state).toBe('conflict');
    events.dispatchEvent(new Event('online'));
    await harness.settle();
    expect(writes).toHaveLength(1);
  } finally { harness.unmount(); }
});

test.each([false, true])('a submitted offline draft is retried after reopening (already online: %s)', async (alreadyOnline) => {
  const events = new EventTarget();
  const connection = { onLine: false };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: connection });
  let file = 'First.\n\nWrong word.\n\nLast.\n';
  let draft: { text: string; version: string } | null = null;
  let queued = false;
  const queue = { read: () => queued && draft !== null, set: (pending: boolean) => { queued = pending; } };
  const writes: Array<[string, string | number | undefined]> = [];
  const port: MarkdownFilePort = {
    read: async () => ({ ok: true, text: file, version: 'v1' }),
    write: async (text, version) => { writes.push([text, version]); file = text; return { ok: true, version: 'v2' }; },
    draft: { read: () => draft, keep: (text, version) => { draft = { text, version }; return true; }, drop: () => { draft = null; } },
  };
  let submit!: () => Promise<boolean>, touched!: () => void;
  function Screen() {
    const editor = useMarkdownFile(port);
    submit = usePhoneEditsQueue(true, port, editor.store, editor.keep, queue, editor.opened.state === 'ready');
    touched = editor.touched;
    editor.now.current = () => 'First.\n\nRight word.\n\nLast.\n';
    return null;
  }
  const first = createReactHookHarness(React);
  try {
    first.render(Screen);
    await first.settle();
    first.act(touched);
    expect(await submit()).toBe(false);
  } finally { first.unmount(); }
  connection.onLine = alreadyOnline;
  const reopened = createReactHookHarness(React);
  try {
    reopened.render(Screen);
    await reopened.settle();
    if (!alreadyOnline) {
      connection.onLine = true;
      events.dispatchEvent(new Event('online'));
      await reopened.settle();
    }
    expect(writes).toEqual([['First.\n\nRight word.\n\nLast.\n', 'v1']]);
    expect(file).toBe('First.\n\nRight word.\n\nLast.\n');
  } finally { reopened.unmount(); }
});

test('queue markers survive a new instance but never submit an ordinary draft', () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
  try {
    expect(keepDraft('test.md', { text: 'Edited', version: 'v1' })).toBe(true);
    const first = phoneQueuePersistence('test.md');
    expect(first.read()).toBe(false);
    first.set(true);
    const reopened = phoneQueuePersistence('test.md');
    expect(reopened.read()).toBe(true);
    expect(phoneQueuePersistence('other.md').read()).toBe(false);
    reopened.set(false);
    expect(first.read()).toBe(false);
  } finally {
    if (prior) Object.defineProperty(globalThis, 'localStorage', prior);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
