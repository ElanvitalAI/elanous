import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { createDesignBoard } from '../../../../../src/design/design-model';
import { DesignCanvasEditor } from './DesignCanvasEditor';
import { DesignBoardScreen } from './DesignBoardScreen';
import { DesignApplyCard } from './DesignApplyCard';

const original = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event, act: (globalThis as any).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
beforeEach(async () => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  Object.assign(globalThis, { window: original.window, document: original.document, navigator: original.navigator, HTMLElement: original.HTMLElement, Node: original.Node, Event: original.Event, IS_REACT_ACT_ENVIRONMENT: original.act });
});
const board = createDesignBoard({ id: 'b', projectId: 'p', title: 'Example', themeTokens: { '--surface': '#ffffff' }, frames: [{ id: 'f', title: 'Frame', stepId: null, device: 'mobile', width: 390, height: 844, layers: [{ id: 'l', name: 'Button', kind: 'button', tokenRefs: {} }] }] });
const client = { fetchResponse: async (path: string, init?: RequestInit) => {
  if (init?.method === 'POST') return Response.json({ ok: true, status: 'ready', id: 'receipt', file: 'app.css', diff: 'diff' });
  if (path.includes('themes=1')) return Response.json({ ok: true, themes: [] });
  return Response.json({ ok: true, board });
} };
async function click(selector: string) { const el = host.querySelector(selector)!; expect(el).not.toBeNull(); await act(async () => { el.dispatchEvent(new window.Event('click', { bubbles: true })); }); }
for (const language of ['ko-KR', 'en-US', ''] as const) test(`design language ${language || 'unknown'}`, async () => {
  Object.defineProperty(navigator, 'language', { value: language, configurable: true });
  await act(async () => root.render(<DesignCanvasEditor board={board} frameId="f" onSave={async b => b} />));
  const canvas = host.textContent!;
  if (language === 'ko-KR') expect(canvas).toContain('레이어');
  else { expect(canvas).toContain('Layers'); expect(canvas).not.toMatch(/[가-힣]/u); }
  const radius = host.querySelector<HTMLInputElement>('[data-el="design.canvas.prop.radius"]')!;
  radius.value = '-1';
  await act(async () => { radius.closest('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.querySelector('[data-el="design.canvas.refusal"]')!.textContent).toContain(language === 'ko-KR' ? '음수는 쓸 수 없습니다' : 'Negative values are not allowed');
  await act(async () => root.render(<DesignApplyCard client={client} boardId="b" dataEl="button" properties={{ color: 'red' }} disabled={false} />));
  await click('[data-el="design.canvas.apply.preview"]');
  const card = host.textContent!;
  expect(card).toContain(language === 'ko-KR' ? '승인하고 골 생성' : 'Approve and create goal');
  if (language !== 'ko-KR') expect(card).not.toMatch(/[가-힣]/u);
  await act(async () => root.render(<DesignBoardScreen id="b" client={client} onOpenFrame={() => {}} />));
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  const boardText = host.textContent!;
  expect(boardText).toContain(language === 'ko-KR' ? '보드' : 'Board');
  if (language !== 'ko-KR') expect(boardText).not.toMatch(/[가-힣]/u);
});
