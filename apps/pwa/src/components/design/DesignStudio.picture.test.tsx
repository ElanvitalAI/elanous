// A photographed window or page comes onto the board: as a screen of its own, or into the screen that is chosen.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { createDesignStore } from '../../../../../src/design/design-store';
import { createDesignBoard } from '../../../../../src/design/design-model';
import { handleDesignBoards } from '../../../../../src/nexus/api/design-boards';
import { studioDoor } from '@/lib/design/studio-door';
import { DesignStudio } from './DesignStudio';

const kept = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event };
let root: import('react-dom/client').Root, host: HTMLElement, folder: string, answers: string[];
const AT = '2026-12-28T00:00:00.000Z';

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.navigator = window.navigator as Navigator;
  Object.defineProperty(globalThis.navigator, 'language', { value: 'ko-KR', configurable: true });
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
  folder = mkdtempSync(join(tmpdir(), 'design-studio-')); answers = [];
});
afterEach(async () => { await act(async () => root.unmount()); Object.assign(globalThis, kept); rmSync(folder, { recursive: true, force: true }); });

const store = () => createDesignStore({ projectRoot: folder });
const board = () => store().loadBoard('icon')!;
const wait = async (ms = 30) => { await act(async () => { await new Promise((done) => setTimeout(done, ms)); }); }; // the page's own answers arrive over promises
async function show(): Promise<void> {
  store().saveBoard(createDesignBoard({ id: 'icon', projectId: 'p', title: '아이콘', updatedAt: AT }));
  const client = { fetchResponse: async (path: string, init?: RequestInit) => handleDesignBoards(new Request(`http://x${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), askEdit: async () => answers.shift() ?? '' }) };
  const door = studioDoor(client as never, 'icon');
  const first = await door.look();
  await act(async () => { root.render(<DesignStudio board={first!} door={door} />); });
}

test('a photographed window pasted on an empty board becomes a screen of its own; the next one goes into the chosen screen', async () => {
  await show();
  const dot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const kept = globalThis.FileReader;
  globalThis.FileReader = class { result = ''; onload: (() => void) | null = null; readAsDataURL() { this.result = `data:image/png;base64,${dot.toString('base64')}`; queueMicrotask(() => this.onload?.()); } } as never;
  try {
    const paste = async () => { const event = new Event('paste', { bubbles: true, cancelable: true }); Object.assign(event, { clipboardData: { files: [new File([dot], '우리 창.png', { type: 'image/png' })], getData: () => '' } }); await act(async () => { host.querySelector('[data-el="design.studio.stage"]')!.dispatchEvent(event); }); await wait(300); };
    await paste();
    expect(board().frames.map((f) => [f.title, f.layers.length])).toEqual([['우리 창', 1]]);
    expect(board().frames[0]!.layers[0]!.kind).toBe('image');
    await paste();
    expect(board().frames.map((f) => f.layers.length)).toEqual([2]);
  } finally { globalThis.FileReader = kept; }
});
