import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { InstantAppView, type AppClient } from './InstantAppView';
import { screenWords } from '../../lib/screen-words';

const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event'] as const;
const saved = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let root: Root | undefined;
let dom: JSDOM | undefined;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom?.window.close();
  for (const key of keys) {
    const descriptor = saved[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as Record<string, unknown>)[key];
  }
});

test('a retired version says unavailable rather than claiming the app is gone', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/apps/', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const client: AppClient = {
    fetchResponse: async () => new Response(),
    fetchJson: async () => { throw new Error('version-unavailable'); },
  };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(InstantAppView, { client, slug: 'notes', version: 1 })); });
  expect(dom.window.document.querySelector('[role="alert"]')?.textContent).toContain('This version is unavailable. It may have been archived.');
  expect(dom.window.document.querySelector('iframe')).toBeNull();
});

test('opening newest preview lets the person select the live version again', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/apps/', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const calls: Array<{ path: string; method?: string }> = [];
  let live = 1;
  const client: AppClient = {
    fetchResponse: async () => new Response(),
    fetchJson: async <T,>(path: string, init?: RequestInit): Promise<T> => {
      calls.push({ path, method: init?.method });
      if (path.endsWith('/use')) { live = JSON.parse(String(init?.body)).version; return {} as T; }
      const requested = new URL(path, 'http://localhost').searchParams.get('v');
      const n = requested ? Number(requested) : live;
      return { app: { slug: 'notes', title: 'Notes', current: live, versions: [{ n: 1 }, { n: 2 }] }, page: `<p>version ${n}</p>` } as T;
    },
  };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(InstantAppView, { client, slug: 'notes', newestOnOpen: true })); });
  const select = dom.window.document.querySelector('select')!;
  const page = () => dom!.window.document.querySelector('iframe')!.srcdoc;
  expect(page()).toContain('version 2');
  expect(select.value).toBe('2');
  expect(live).toBe(1);
  expect(calls.some(call => call.method === 'POST')).toBe(false);
  await act(async () => { select.value = '1'; select.dispatchEvent(new dom!.window.Event('change', { bubbles: true })); });
  expect(select.value).toBe('1');
  expect(page()).toContain('version 1');
  expect(live).toBe(1);
  expect(calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/v1/instant-apps/notes/use']);
});

test('newest published version remains selectable without publishing a preview', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/apps/', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  let live = 1;
  const posts: number[] = [];
  const client: AppClient = {
    fetchResponse: async () => new Response(),
    fetchJson: async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (path.endsWith('/use')) { live = JSON.parse(String(init?.body)).version; posts.push(live); return {} as T; }
      const requested = new URL(path, 'http://localhost').searchParams.get('v');
      return { app: { slug: 'notes', title: 'Notes', current: live, versions: [{ n: 1 }, { n: 2 }, { n: 3, preview: true }] }, page: `<p>version ${requested ?? live}</p>` } as T;
    },
  };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(InstantAppView, { client, slug: 'notes', newestOnOpen: true })); });
  const select = dom.window.document.querySelector('select')!;
  expect(dom.window.document.querySelector('iframe')!.srcdoc).toContain('version 2');
  expect(select.value).toBe('2');
  expect(Array.from(select.options, option => option.value)).toEqual(['1', '2']);
  expect(posts).toEqual([]);
  await act(async () => { select.value = '1'; select.dispatchEvent(new dom!.window.Event('change', { bubbles: true })); });
  expect(select.value).toBe('1');
  expect(posts).toEqual([1]);
  expect(dom.window.document.querySelector('iframe')!.srcdoc).toContain('version 1');
  await act(async () => { root!.render(createElement(InstantAppView, { client, slug: 'notes', version: 3 })); });
  expect(dom.window.document.querySelector('iframe')!.srcdoc).toContain('version 3');
  expect(select.value).toBe('3');
  expect(select.selectedOptions[0].disabled).toBe(true);
  expect(posts).toEqual([1]);
});

test('comment and main screen translations remain available together', () => {
  expect(screenWords('Pin comment', true)).toBe('의견 남기기');
  expect(screenWords('Waiting items could not be loaded. Try again.', true)).toBe('기다리는 일을 불러오지 못했어요. 다시 해 주세요.');
  expect(screenWords('Quick things', true)).toBe('빠른 것');
  expect(screenWords('Next meeting', true)).toBe('다음 일정');
  expect(screenWords('Pin comment', false)).toBe('Pin comment');
});

test('comments follow the displayed preview version instead of the live version', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/apps/', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  const client: AppClient = {
    fetchResponse: async () => new Response(),
    fetchJson: async <T,>(path: string): Promise<T> => {
      if (path.endsWith('/comments')) return { comments: [
        { id: 'a', version: '1', elementName: 'Live pin', text: 'Live', x: 0.1, y: 0.2 },
        { id: 'b', version: '2', elementName: 'Preview pin', text: 'Preview', x: 0.3, y: 0.4 },
      ] } as T;
      const requested = new URL(path, 'http://localhost').searchParams.get('v');
      return { app: { slug: 'notes', title: 'Notes', current: 1, versions: [{ n: 1 }, { n: 2 }] }, page: `<p>version ${requested ?? 1}</p>` } as T;
    },
  };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(InstantAppView, { client, slug: 'notes', newestOnOpen: true })); });
  await act(async () => { (dom!.window.document.querySelector('[data-elanous-instant-app-comments]') as HTMLButtonElement).click(); });
  const surface = dom.window.document.querySelector('[data-elanous-comment-surface]')!;
  expect(dom.window.document.querySelector('iframe')!.srcdoc).toContain('version 2');
  expect(surface.textContent).toContain('Preview pin');
  expect(surface.textContent).not.toContain('Live pin');
});

test('a new preview appears when the app changes without changing the live version', async () => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/apps/', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  Object.defineProperty(dom.window.document, 'visibilityState', { configurable: true, value: 'visible' });
  let versions = [{ n: 1, at: '', sha: 'a' }];
  const client: AppClient = {
    fetchResponse: async () => new Response(),
    fetchJson: async <T,>() => ({ app: { slug: 'notes', title: 'Notes', current: 1, versions }, page: '<html>live</html>' }) as T,
  };
  root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => { root!.render(createElement(InstantAppView, { client, slug: 'notes' })); });
  expect(dom.window.document.querySelector('a[href*="version=2"]')).toBeNull();
  versions = [...versions, { n: 2, at: '', sha: 'b', preview: true, base: 1 } as typeof versions[number]];
  await act(async () => { dom!.window.dispatchEvent(new dom!.window.Event('elanous:instant-app-changed')); });
  expect(dom.window.document.querySelector('a[href*="version=2"]')).not.toBeNull();
});
