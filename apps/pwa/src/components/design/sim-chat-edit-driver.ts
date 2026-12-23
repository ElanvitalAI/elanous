import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import type { DesignBoard } from '../../../../../src/design/design-model';
import { saveDesignBoard, type DesignApplyClient } from '../../lib/design/design-boards-client';
import { DesignCanvasEditor } from './DesignCanvasEditor';

/** Drives the actual editor with a fake DOM and the scene's in-process API device. */
export async function driveChatEdit(client: DesignApplyClient, board: DesignBoard, frameId: string, setAnswer: (value: number) => void, storedRadius: () => number | undefined) {
  const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const globals = globalThis as unknown as Record<string, unknown>;
  const saved = new Map(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globals, k)]));
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globals, key, { value, configurable: true, writable: true });
  }
  let root: import('react-dom/client').Root | undefined;
  try {
    const { createRoot } = await import('react-dom/client');
    const host = window.document.getElementById('root')!;
    root = createRoot(host as unknown as HTMLElement);
    await act(async () => root!.render(createElement(DesignCanvasEditor, {
      board, frameId, applyClient: client, storage: null,
      onSave: async (next: DesignBoard) => { const result = await saveDesignBoard(client, next); if (!result.ok) throw new Error(result.reason); return result.board; },
    })));
    const input = host.querySelector<HTMLInputElement>('[data-el="design.chat.input"]');
    if (!input) throw new Error('Missing chat input');
    input.value = 'Make the button rounder';
    const submit = async () => { await act(async () => { input.closest('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); }); };
    const click = async (selector: string) => { const el = host.querySelector(selector); if (!el) throw new Error(`Missing ${selector}`); await act(async () => { el.dispatchEvent(new window.Event('click', { bubbles: true })); }); };
    setAnswer(16);
    await submit();
    const preview = host.querySelector('[data-el="design.chat.preview"]')?.textContent ?? '';
    const count = host.querySelector('[data-el="design.chat.preview"]')?.querySelectorAll('p:not([role])').length ?? 0;
    await click('[data-el="design.chat.cancel"]');
    const canceled = !host.querySelector('[data-el="design.chat.preview"]');
    const afterCancel = storedRadius();
    await submit();
    await click('[data-el="design.chat.apply"]');
    const afterApply = storedRadius();
    setAnswer(12);
    await submit();
    const second = host.querySelector('[data-el="design.chat.preview"]')?.textContent ?? '';
    await click('[data-el="design.chat.apply"]');
    return { preview, count, canceled, afterCancel, afterApply, second, final: storedRadius() };
  } finally {
    if (root) await act(async () => root!.unmount());
    for (const key of keys) { const descriptor = saved.get(key); if (descriptor) Object.defineProperty(globals, key, descriptor); else delete globals[key]; }
  }
}
