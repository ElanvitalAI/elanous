// DOCS-PACK-LOOK-FIRST — a person opens a project file beside the ways to start, sees its documents once, looks for a word, and goes back.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PACK_NOT_OPENED, type OpenPack } from '../../../../../../src/design/docs/pack/pack-open';
import { keepDraft, readDraft } from '@/lib/design/doc-drafts';
import { PackLook } from './PackLook';
import { usePackOpen } from './PackDrop';

const keys = ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MutationObserver', 'getComputedStyle', 'localStorage', 'sessionStorage'] as const;
const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let dom: JSDOM, root: Root;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://here.test/app/design/?path=docs/plan.puml', pretendToBeVisual: true });
  for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key] });
  root = createRoot(dom.window.document.getElementById('root')!);
});
afterEach(async () => { await act(async () => root.unmount()); dom.window.close(); for (const key of keys) { const was = saved[key]; if (was) Object.defineProperty(globalThis, key, was); else delete (globalThis as Record<string, unknown>)[key]; } });

const all = (query: string): HTMLElement[] => [...dom.window.document.querySelectorAll<HTMLElement>(query)];
const settle = (): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, 60)); });
const sum = async (text: string): Promise<string> => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
async function file(): Promise<File> {
  const docs = [['docs/plan.puml', '@startuml\nA -> B\n@enduml', 'something else'], ['docs/note.puml', '@startuml\nC -> D\n@enduml', null]] as const, zip = new JSZip();
  zip.file('mimetype', 'application/vnd.elanous.project+zip');
  zip.file('elanous-project.json', JSON.stringify({ format: 'elanous-project', formatVersion: '1.0', needs: [], project: { id: 'a', name: 'a', madeAt: '2027-01-01T00:00:00Z' },
    files: await Promise.all(docs.map(async ([path, text, said]) => ({ path, kind: 'plantuml', bytes: text.length, sha256: await sum(said ?? text) }))), map: [{ id: 'x' }], boards: [], structure: null, collaboration: [], state: {}, 'left out': [], thumbnail: null }));
  for (const [path, text] of docs) zip.file(path, text);
  return new File([await zip.generateAsync({ type: 'arraybuffer' })], 'shop.elanous');
}
function Home() {
  const [pack, setPack] = useState<OpenPack | null>(null), open = usePackOpen(setPack);
  return createElement('div', { ...open.drop, id: 'home' }, pack ? createElement(PackLook, { pack, onClose: () => setPack(null) }) : [createElement('div', { key: 'b' }, open.button), createElement('div', { key: 'e' }, open.error)]);
}
const drop = async (one: File): Promise<boolean> => {
  const event = new dom.window.Event('drop', { bubbles: true, cancelable: true }); Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [one] } });
  await act(async () => { all('#home > *')[0]!.dispatchEvent(event); }); await settle(); return event.defaultPrevented;
};

test('a dropped project file shows each document once, marks the changed one, finds words, and closes', async () => {
  keepDraft('docs/note.puml', { text: 'my own words', version: 'v' });
  await act(async () => root.render(createElement(Home))); expect(all('[data-el="design.pack.open"]')).toHaveLength(1);
  expect(await drop(new File(['x'], 'x.elanous'))).toBe(true); expect([PACK_NOT_OPENED.notOne, '엘라누스 프로젝트 파일이 아니에요.']).toContain(all('[data-el="design.pack.error"]')[0]!.textContent!); expect(all('[data-el="design.pack.look"]')).toHaveLength(0);
  await drop(await file()); await settle();
  expect(all('[data-el="design.pack.look"]')).toHaveLength(1);
  const rows = all('aside [data-el="design.docs.file"]'); expect(rows.length, all("[data-el=\"design.pack.tabs\"]")[0]!.innerHTML.slice(0, 200)).toBe(2); expect(rows.map((row) => row.title).sort()).toEqual(['docs/note.puml', 'docs/plan.puml']);
  expect(all('aside [data-el="design.pack.changed"]').map((mark) => mark.closest('button')!.title)).toEqual(['docs/plan.puml']);
  // No button that does nothing, no list of paths beside the documents, no raw text, nothing of the person's own unsaved words, no document opened by the address.
  for (const gone of ['design.pack.make-project', 'design.pack.map', 'design.pack.document']) expect(all(`[data-el="${gone}"]`)).toHaveLength(0);
  expect(all('[role="tab"]')).toHaveLength(0); expect(dom.window.document.body.textContent).not.toContain('my own words'); expect(all('aside li').some((row) => /Not saved|저장/u.test(row.textContent ?? ''))).toBe(false);
  await act(async () => rows.find((row) => row.title === 'docs/note.puml')!.click()); await settle(); expect(all('[role="tab"]')).toHaveLength(1); expect(dom.window.location.search).toBe('?path=docs/plan.puml');
  expect(dom.window.document.body.textContent).not.toContain('my own words'); expect(all('textarea').map((field) => (field as HTMLTextAreaElement).value)).toEqual(['@startuml\nC -> D\n@enduml']); expect(readDraft('docs/note.puml')?.text).toBe('my own words');
  const search = all('aside input[type="search"]').at(-1) as HTMLInputElement;
  const typing = Object.entries(search).find(([key]) => key.startsWith('__reactProps$'))![1] as { onChange: (event: unknown) => void };
  await act(async () => typing.onChange({ target: { value: 'c -> d' } })); await settle();
  expect(all('aside')[0]!.textContent).toContain('docs/note.puml:2');
  await act(async () => all('[data-el="design.pack.close"]')[0]!.click()); expect(all('[data-el="design.pack.look"]')).toHaveLength(0); expect(all('[data-el="design.pack.open"]')).toHaveLength(1); expect(all('[data-el="design.pack.error"]')).toHaveLength(0);
});

test('every reason a file does not open has its sentence in the word list', async () => {
  const { KO } = await import('@/lib/screen-words') as unknown as { KO?: Record<string, string> }, { PACK_LOOK_FIRST_KO } = await import('@/lib/words/pack-look-first'), { DESIGN_DOCS_KO } = await import('@/lib/words/design-docs') as unknown as { DESIGN_DOCS_KO?: Record<string, string> };
  const list = { ...KO, ...DESIGN_DOCS_KO, ...PACK_LOOK_FIRST_KO };
  for (const reason of Object.values(PACK_NOT_OPENED)) { expect(/[가-힣]/u.test(reason)).toBe(false); expect(list[reason], reason).toMatch(/[가-힣]/u); }
});
