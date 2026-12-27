import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { setMermaidLoaderForTest } from '@/components/vault/MermaidDiagram';
import { ChatMessageView } from '../ChatMessage';
import type { ChatMessage } from '@/lib/chat-runtime';
import { asksForOutside, diagramFile, diagramUrl } from './ChatDiagram';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MutationObserver', 'getComputedStyle'] as const;
const before = Object.fromEntries(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
const asked: { source: string; options: Record<string, unknown> }[] = [];
let options: Record<string, unknown> = {};
let host: HTMLElement;
let root: import('react-dom/client').Root;
beforeAll(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  for (const key of names) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? window : key === 'getComputedStyle' ? () => ({ colorScheme: 'light' }) : (window as unknown as Record<string, unknown>)[key] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setMermaidLoaderForTest(async () => ({
    initialize: ((next: Record<string, unknown>) => { options = next; }) as never,
    render: (async (_id: string, source: string) => {
      asked.push({ source, options });
      if (source.includes('WRONG')) throw new Error('Parse error on line 2');
      return { svg: `<svg id="x" width="100%" viewBox="0 0 200 100" style="max-width: 200px;"><text>${source.length}</text></svg>` };
    }) as never,
  }));
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
}, 60_000);
beforeEach(() => { asked.length = 0; });
afterAll(async () => {
  await act(async () => { root.unmount(); });
  setMermaidLoaderForTest(null);
  for (const key of names) { const was = before[key]; if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key); }
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

const show = async (text: string, wait: number, role: 'assistant' | 'user' = 'assistant', streaming = false): Promise<void> => {
  const message = { id: 'm', role, text, streaming, timestamp: 0, blocks: [{ kind: 'text', text }] } as unknown as ChatMessage;
  await act(async () => { root.render(<ChatMessageView message={message} />); });
  await act(async () => { await new Promise((done) => setTimeout(done, wait)); });
};
const fence = (source: string): string => `순서입니다.\n\n\`\`\`mermaid\n${source}\n\`\`\``;
const state = (): string | null => host.querySelector('[data-elanous-chat-diagram]')?.getAttribute('data-elanous-chat-diagram') ?? null;

test('a mermaid block is drawn as an image once the answer is written; until then it is its code, however long it rests', async () => {
  await show(fence('flowchart LR\n  A[주문'), 900, 'assistant', true);
  expect(state()).toBe('waiting');
  expect(host.textContent).toContain('A[주문');
  expect(asked).toEqual([]);
  await show(fence('flowchart LR\n  A[주문] --> B[포장]'), 100);
  expect(state()).toBe('drawn');
  expect(asked.map((row) => row.source.trim())).toEqual(['flowchart LR\n  A[주문] --> B[포장]']);
  expect(asked[0]!.options).toMatchObject({ securityLevel: 'strict', htmlLabels: false, gantt: { useWidth: 820 } });
  expect(host.querySelector('[data-elanous-chat-diagram] img')!.getAttribute('src')).toStartWith('data:image/svg+xml');
  expect(host.querySelector('[data-elanous-chat-diagram] svg')).toBeNull();
  for (const name of ['large', 'svg', 'png', 'code']) expect(host.querySelector(`[data-elanous-chat-diagram-${name}]`)).not.toBeNull();
  await act(async () => { host.querySelector('[data-elanous-chat-diagram-large]')!.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(document.querySelector('[data-elanous-chat-diagram-full] img')).not.toBeNull();
  await act(async () => { document.querySelector('[data-elanous-chat-diagram-close]')!.dispatchEvent(new window.Event('click', { bubbles: true })); });
  expect(document.querySelector('[data-elanous-chat-diagram-full]')).toBeNull();
}, 20_000);

test('the save buttons give the file; a PNG that cannot be made says so', async () => {
  const g = globalThis as Record<string, unknown>;
  const was = { Image: g.Image, make: URL.createObjectURL, drop: URL.revokeObjectURL };
  const create = document.createElement.bind(document);
  const files: { name: string; type: string }[] = [];
  let made: Blob | null = null, canMake = true, drawnAt: number[] = [];
  const press = async (name: string): Promise<void> => { await act(async () => {
    host.querySelector(`[data-elanous-chat-diagram-${name}]`)!.dispatchEvent(new window.Event('click', { bubbles: true }));
    await new Promise((done) => setTimeout(done, 30));
  }); };
  try {
    g.Image = class { src = ''; async decode(): Promise<void> {} };
    URL.createObjectURL = (blob) => { made = blob as Blob; return 'blob:x'; };
    URL.revokeObjectURL = () => {};
    document.createElement = ((tag: string) => {
      if (tag === 'canvas') return { width: 0, height: 0, getContext: () => ({ drawImage: (...all: unknown[]) => { drawnAt = all.slice(3) as number[]; } }), toBlob: (done: (b: Blob | null) => void) => done(canMake ? new Blob(['p'], { type: 'image/png' }) : null) };
      const el = create(tag) as HTMLAnchorElement;
      if (tag === 'a') el.click = () => { files.push({ name: el.download, type: made!.type }); };
      return el;
    }) as never;
    await show(fence('flowchart LR\n  저장 --> 파일'), 100);
    await press('svg');
    expect(await made!.text()).toStartWith('<svg width="232" height="132"');
    await press('png');
    expect(files).toEqual([{ name: 'diagram.svg', type: 'image/svg+xml' }, { name: 'diagram.png', type: 'image/png' }]);
    expect(drawnAt).toEqual([464, 264]);
    expect(host.querySelector('[role="status"]')).toBeNull();
    canMake = false;
    await press('png');
    expect(files).toHaveLength(2);
    expect(host.querySelector('[role="status"]')!.textContent).toContain('SVG');
  } finally {
    document.createElement = create;
    Object.assign(g, { Image: was.Image });
    URL.createObjectURL = was.make;
    URL.revokeObjectURL = was.drop;
  }
}, 20_000);

test('a wrong one stays code with one line why; one that asks for an outside picture never reaches the renderer', async () => {
  await show(fence('flowchart LR\n  WRONG ['), 100);
  expect(state()).toBe('wrong');
  expect(host.textContent).toContain('WRONG [');
  asked.length = 0;
  await show(fence('flowchart LR\n  A@{ img: "https://x.example/a.png" }'), 100);
  expect(state()).toBe('outside');
  expect(asked).toEqual([]);
  for (const bad of ['style A fill:url(https://x.example/a)', 'A["<img src=x>"]', '%%{init: {"themeCSS": "@import x"}}%%', 'A@{ "img": "//x" }']) expect(asksForOutside(bad)).toBe(true);
  for (const good of ['A[이미지 고르기] --> B', 'A --> B{맞나요?}', 'note over A: curly url here']) expect(asksForOutside(good)).toBe(false);
}, 20_000);

test('what the person pasted stays code', async () => {
  await show(fence('flowchart LR\n A --> B'), 50, 'user');
  expect(state()).toBeNull();
  expect(host.textContent).toContain('A --> B');
});

test('the saved file has its size and its ground written in', () => {
  const drawn = diagramFile('<svg id="x" width="100%" style="max-width: 200px;" viewBox="-8 -8 200 100"><g/></svg>', false)!;
  expect([drawn.width, drawn.height]).toEqual([232, 132]);
  expect(drawn.svg).toStartWith('<svg width="232" height="132" viewBox="-24 -24 232 132" id="x"');
  expect(drawn.svg).toContain('fill="#ffffff"/><g/>');
  expect(drawn.svg.match(/width="/g)).toHaveLength(2);
  expect(decodeURIComponent(diagramUrl('<svg>가#</svg>').split(',')[1]!)).toBe('<svg>가#</svg>');
  expect(diagramFile('<svg><g/></svg>', false)).toBeNull();
});
