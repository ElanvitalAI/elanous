/// <reference types="bun-types" />
// DESIGN-DOCS-TABS — a person opens two documents, types in one, looks elsewhere, closes, leaves and comes back: no typed word is lost
// unless the person says so, and saving gives back the version that was read.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { byFolder, DocTabs } from './DocTabs';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'localStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const g = globalThis as Record<string, unknown>;
const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
let root: import('react-dom/client').Root;
let host: HTMLElement;
let kept: Map<string, string>;
let address: string;
const set = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };

async function mount(): Promise<void> {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const location = { get href() { return address; }, get search() { return new URL(address).search; } };
  const history = { state: null, replaceState: (_: unknown, __: string, to: URL | string) => { address = String(to); } };
  Object.defineProperty(window, 'location', { value: location, configurable: true });
  Object.defineProperty(window, 'history', { value: history, configurable: true });
  set('window', window); set('document', window.document); set('navigator', window.navigator);
  set('HTMLElement', window.HTMLElement); set('Node', window.Node); set('Event', window.Event);
  host = window.document.getElementById('root') as unknown as HTMLElement;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
}

beforeEach(async () => {
  kept = new Map(); address = 'http://here.test/app/design/docs/';
  set('IS_REACT_ACT_ENVIRONMENT', true);
  set('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } });
  await mount();
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  for (const [name, was] of saved) { if (was) Object.defineProperty(globalThis, name, was); else delete g[name]; }
});

test('a person selects documents and ends the link from the documents screen', async () => {
  const project = fakeProject();
  let links: { id: string; docPaths: string[]; expiresAt: string }[] = [];
  const client = { fetchResponse: async (where: string, init?: RequestInit) => {
    if (!new URL(where, 'http://here.test').pathname.endsWith('/v1/design/links')) return project.fetchResponse(where, init);
    if (!init) return Response.json({ ok: true, links });
    const body = JSON.parse(String(init.body)) as { action: string; docPaths?: string[]; id?: string };
    if (body.action === 'make') { links = [{ id: 'one', docPaths: body.docPaths!, expiresAt: '2030-01-01' }]; return Response.json({ ok: true, id: 'one', url: 'https://private/link' }); }
    links = links.filter((link) => link.id !== body.id); return Response.json({ ok: true });
  } };
  await act(async () => { root.render(<DocTabs client={client} />); }); await settle();
  await press(all('[data-el="design.docs.share"]')[0]);
  const boxes = all('input[type="checkbox"]');
  expect(boxes.length).toBe(2);
  await act(async () => { for (const box of boxes) props(box).onChange!({ target: { checked: true } }); });
  await press(all('[data-el="design.docs.share.make"]')[0]);
  expect(links[0]?.docPaths).toEqual(['docs/plan.puml', 'docs/notes.puml']);
  expect((all('input[aria-label="Link"]')[0] as HTMLInputElement).value).toBe('https://private/link');
  await press(all('[data-el="design.docs.share.end"]')[0]);
  expect(links).toEqual([]);
  expect(all('input[aria-label="Link"]')).toHaveLength(0);
});

function fakeProject() {
  const files = new Map([['docs/plan.puml', { text: '# Plan\n', version: 'v1' }], ['docs/notes.puml', { text: 'notes', version: 'n1' }]]);
  const writes: { path: string; text: string; version: string }[] = [];
  return {
    files, writes,
    async fetchResponse(where: string, init?: RequestInit): Promise<Response> {
      const url = new URL(where, 'http://here.test');
      const path = url.searchParams.get('path');
      if (url.searchParams.get('action') === 'new' && init?.method === 'POST') {
        files.set('docs/new.md', { text: '# New', version: 'new' });
        return Response.json({ ok: true, path: 'docs/new.md' });
      }
      if (!path) return Response.json({ ok: true, folder: '/p', files: [...files.keys()].filter((p) => p.toLowerCase().includes((url.searchParams.get('find') ?? '').toLowerCase())).map((p) => ({ path: p, kind: 'markdown', bytes: 1, changedAt: '', editable: true })) });
      const file = files.get(path);
      if (!file) return Response.json({ ok: false, reason: 'gone' });
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { text: string; version: string };
        writes.push({ path, ...body });
        if (body.version !== file.version) return Response.json({ ok: false, reason: 'changed' });
        files.set(path, { text: body.text, version: `${file.version}+` });
        return Response.json({ ok: true, version: `${file.version}+` });
      }
      return Response.json({ ok: true, path, kind: 'markdown', text: file.text, version: file.version });
    },
  };
}

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 5)); }); };
const all = (selector: string): Element[] => [...host.querySelectorAll(selector)];
const props = (el: Element): Record<string, (event: unknown) => void> => (el as unknown as Record<string, Record<string, (event: unknown) => void>>)[Object.keys(el).find((k) => k.startsWith('__reactProps'))!]!;
const press = async (el: Element | undefined): Promise<void> => { await act(async () => { props(el!).onClick!({}); }); await settle(); };
const area = (path: string): Element => all('textarea').find((el) => el.getAttribute('aria-label') === path)!;
const textOf = (path: string): string => String((props(area(path)) as unknown as { value: string }).value);
const type = async (path: string, value: string): Promise<void> => { await act(async () => { props(area(path)).onChange!({ target: { value } }); }); };
const row = (path: string): Element | undefined => all('[data-el="design.docs.file"]').find((el) => el.getAttribute('title') === path);
const tabClose = (name: string): Element | undefined => all('[data-el="design.docs.close"]').find((el) => el.getAttribute('aria-label')?.includes(name));

test('a sync pair opens both versions and sends the selected version with the versions read', async () => {
  const original = 'docs/plan.puml';
  const other = 'docs/plan (다른 컴퓨터 2026-12-23).puml';
  let selection: unknown;
  const client = { async fetchResponse(where: string, init?: RequestInit): Promise<Response> {
    const url = new URL(where, 'http://here.test');
    const path = url.searchParams.get('path');
    if (url.searchParams.get('action') === 'pair-choose') {
      selection = JSON.parse(String(init?.body));
      return Response.json({ ok: true });
    }
    if (!path) return Response.json({ ok: true, folder: '/p', files: [original, other].map((name) => ({ path: name, syncPair: name === original ? other : original, kind: 'plantuml', bytes: 1, changedAt: '', editable: true })) });
    return Response.json({ ok: true, path, kind: 'plantuml', text: path === original ? 'first line' : 'second line', version: path === original ? 'v1' : 'v2' });
  } };
  await act(async () => { root.render(<DocTabs client={client} />); }); await settle();
  expect(row(original)?.textContent).toContain('Two sync versions');
  await press(row(other));
  expect(row(other)?.textContent).toContain('Two sync versions');
  expect(row(other)?.querySelector('[data-el="design.docs.open-mark"]')?.getAttribute('title')).toBe('Open in tabs');
  expect(host.querySelector('[data-el="design.docs.both-versions"]')?.textContent).toContain('first line');
  expect(host.querySelector('[data-el="design.docs.both-versions"]')?.textContent).toContain('second line');
  await press(all('[data-el="design.docs.both-versions"] button').find(el => el.textContent === 'Use this version'));
  expect(selection).toEqual({ other, choice: 'this', originalVersion: 'v1', otherVersion: 'v2' });
});

test('a sync pair in the right split can be resolved without losing the left tab', async () => {
  const original = 'docs/plan.puml';
  const other = 'docs/plan (다른 컴퓨터 2026-12-23).puml';
  const unrelated = 'docs/notes.puml';
  let resolved = false;
  const client = { async fetchResponse(where: string): Promise<Response> {
    const url = new URL(where, 'http://here.test');
    const path = url.searchParams.get('path');
    if (url.searchParams.get('action') === 'pair-choose') { resolved = true; return Response.json({ ok: true }); }
    if (!path) return Response.json({ ok: true, folder: '/p', files: [original, ...(resolved ? [] : [other]), unrelated].map((name) => ({ path: name, syncPair: resolved || name === unrelated ? undefined : name === original ? other : original, kind: 'plantuml', bytes: 1, changedAt: '', editable: true })) });
    return Response.json({ ok: true, path, kind: 'plantuml', text: path === other ? 'second line' : 'first line', version: path === other ? 'v2' : 'v1' });
  } };
  await act(async () => { root.render(<DocTabs client={client} />); }); await settle();
  await press(row(unrelated));
  await press(row(other));
  await press(all('[data-el="design.docs.beside"]').find(el => el.parentElement?.textContent?.includes('다른 컴퓨터')));
  const right = host.querySelector('[data-el="design.docs.tabs-right"]');
  expect(right?.textContent).toContain('다른 컴퓨터');
  const comparison = host.querySelector('[data-el="design.docs.both-versions"]');
  expect(comparison?.closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(false);
  expect(comparison?.textContent).toContain('first line');
  expect(comparison?.textContent).toContain('second line');
  await press([...comparison!.querySelectorAll('button')].find(el => el.textContent === 'Use this version'));
  expect(resolved).toBe(true);
  expect(host.querySelector('[data-el="design.docs.tabs-right"]')).toBeNull();
  expect(all('[role="tab"]').map(el => el.textContent)).toContain('notes.puml');
  expect(all('[role="tab"]').map(el => el.textContent)).toContain('plan.puml');
});

test('custom pack viewer opens documents while ordinary markdown keeps finger marking', async () => {
  const project = fakeProject();
  project.files.set('docs/note.md', { text: 'A note', version: 'v1' });
  await act(async () => { root.render(<DocTabs client={project} initialPath="docs/plan.puml" renderViewer={(path, open) => <button data-pack-viewer={path} onClick={() => open('docs/notes.puml')}>{path}</button>} />); }); await settle();
  expect(all('[data-pack-viewer="docs/plan.puml"]')).toHaveLength(1);
  await press(all('[data-pack-viewer="docs/plan.puml"]')[0]);
  expect(all('[data-pack-viewer="docs/notes.puml"]')).toHaveLength(1);
  expect(new URL(address).searchParams.has('path')).toBe(false);
  await act(async () => { root.unmount(); });
  await mount();
  await act(async () => { root.render(<DocTabs client={project} initialPath="docs/note.md" />); }); await settle();
  expect(all('[data-finger-mark-surface="docs/note.md"]')).toHaveLength(1);
  expect(all('[data-finger-mark-start="true"]')).toHaveLength(1);
});

test('visiting ignores the page path but an explicit pack path opens without changing the address', async () => {
  const project = fakeProject();
  address = 'http://here.test/app/design/docs/?path=docs%2Fnotes.puml';
  const visiting = { ...project, visiting: true };
  await act(async () => { root.render(<DocTabs client={visiting} />); }); await settle();
  expect(all('[role="tab"]')).toHaveLength(0);
  await act(async () => { root.render(<DocTabs client={visiting} initialPath="docs/plan.puml" renderViewer={(path) => <span data-pack-viewer={path}>{path}</span>} />); }); await settle();
  expect(all('[data-pack-viewer="docs/plan.puml"]')).toHaveLength(1);
  await press(row('docs/notes.puml'));
  expect(all('[data-pack-viewer="docs/notes.puml"]')).toHaveLength(1);
  await press(tabClose('notes.puml'));
  expect(address).toBe('http://here.test/app/design/docs/?path=docs%2Fnotes.puml');
});

test('custom viewer does not change an existing page address when a tab closes', async () => {
  const project = fakeProject();
  address = 'http://here.test/app/design/docs/?path=docs%2Fnotes.puml';
  await act(async () => { root.render(<DocTabs client={project} initialPath="docs/plan.puml" renderViewer={(path) => <span>{path}</span>} />); }); await settle();
  await press(tabClose('plan.puml'));
  expect(address).toBe('http://here.test/app/design/docs/?path=docs%2Fnotes.puml');
});

test('sync resolution and the custom viewer work together', async () => {
  const original = 'docs/plan.puml';
  const other = 'docs/plan (다른 컴퓨터 2026-12-23).puml';
  const unrelated = 'docs/notes.puml';
  let resolved = false;
  const client = { async fetchResponse(where: string): Promise<Response> {
    const url = new URL(where, 'http://here.test');
    const path = url.searchParams.get('path');
    if (url.searchParams.get('action') === 'pair-choose') { resolved = true; return Response.json({ ok: true }); }
    if (!path) return Response.json({ ok: true, folder: '/p', files: [original, ...(resolved ? [] : [other]), unrelated].map((name) => ({ path: name, syncPair: resolved || name === unrelated ? undefined : name === original ? other : original, kind: 'plantuml', bytes: 1, changedAt: '', editable: true })) });
    return Response.json({ ok: true, path, kind: 'plantuml', text: path === other ? 'second line' : 'first line', version: path === other ? 'v2' : 'v1' });
  } };
  await act(async () => { root.render(<DocTabs client={client} renderViewer={(path) => <span data-custom-viewer={path}>{path}</span>} />); }); await settle();
  await press(row(unrelated));
  expect(host.querySelector(`[data-custom-viewer="${unrelated}"]`)).not.toBeNull();
  await press(row(other));
  expect(host.querySelector('[data-el="design.docs.both-versions"]')?.textContent).toContain('second line');
  expect(host.querySelector(`[data-custom-viewer="${other}"]`)).toBeNull();
  await press(all('[data-el="design.docs.both-versions"] button').find(el => el.textContent === 'Use this version'));
  expect(resolved).toBe(true);
  expect(host.querySelector(`[data-custom-viewer="${original}"]`)).not.toBeNull();
  expect(host.querySelector(`[data-custom-viewer="${unrelated}"]`)).not.toBeNull();
});

test('typed text stays through another tab, a refused close and a save that gives back the version read', async () => {
  const project = fakeProject();
  await act(async () => { root.render(<DocTabs client={project} />); }); await settle();
  await press(row('docs/plan.puml'));
  await type('docs/plan.puml', '# Plan\nmine');
  await press(row('docs/notes.puml'));
  expect(all('[role="tab"]').length).toBe(2);
  expect(textOf('docs/plan.puml')).toBe('# Plan\nmine');
  expect(new URL(address).searchParams.get('path')).toBe('docs/notes.puml');

  await press(tabClose('plan.puml'));
  expect(all('[data-el="design.docs.closing"]').length).toBe(1);
  expect(textOf('docs/plan.puml')).toBe('# Plan\nmine');
  await press(all('[data-el="design.docs.closing"] button')[0]);
  expect(all('[role="tab"]').length).toBe(2);

  await press(all('[data-el="design.docs.save"]')[0]);
  expect(project.writes).toEqual([{ path: 'docs/plan.puml', text: '# Plan\nmine', version: 'v1' }]);
  expect(kept.size).toBe(0);
  await press(tabClose('plan.puml'));
  expect(all('[role="tab"]').length).toBe(1);
  expect(all('[data-el="design.docs.closing"]').length).toBe(0);
});

test('after the window is gone the words come back, and a file changed meanwhile is not written over', async () => {
  const project = fakeProject();
  await act(async () => { root.render(<DocTabs client={project} />); }); await settle();
  await press(row('docs/plan.puml'));
  await type('docs/plan.puml', 'half a sentence');
  await act(async () => { root.unmount(); });
  project.files.set('docs/plan.puml', { text: 'somebody else', version: 'v2' });
  await mount(); // the same address is opened again
  await act(async () => { root.render(<DocTabs client={project} />); }); await settle();
  expect(textOf('docs/plan.puml')).toBe('half a sentence');
  await press(all('[data-el="design.docs.save"]')[0]);
  expect(project.files.get('docs/plan.puml')!.text).toBe('somebody else');
  expect(textOf('docs/plan.puml')).toBe('half a sentence');

  await press(all('[data-el="design.docs.reload"]')[0]);
  expect(textOf('docs/plan.puml')).toBe('somebody else');
  expect(kept.size).toBe(0);
});

test('closing and dropping the text is the only way a draft goes without saving', async () => {
  const project = fakeProject();
  await act(async () => { root.render(<DocTabs client={project} />); }); await settle();
  await press(row('docs/notes.puml'));
  await type('docs/notes.puml', 'changed');
  expect(kept.size).toBe(1);
  await press(tabClose('notes.puml'));
  await press(all('[data-el="design.docs.discard"]')[0]);
  expect(all('[role="tab"]').length).toBe(0);
  expect(kept.size).toBe(0);
  expect(project.writes).toEqual([]);
});

test('folders stand as groups, newest change first, and a folded one hides its files', async () => {
  const row = (path: string, changedAt: string) => ({ path, kind: 'markdown' as const, bytes: 1, changedAt, editable: true });
  expect(byFolder([row('a/old.md', '1'), row('b/mid.md', '2'), row('a/new.md', '3')]).map(([folder, files]) => [folder, files.map((f) => f.path)]))
    .toEqual([['a', ['a/new.md', 'a/old.md']], ['b', ['b/mid.md']]]);
  await act(async () => { root.render(<DocTabs client={fakeProject()} />); }); await settle();
  expect(all('aside [data-el="design.docs.file"]').length).toBe(2);
  await press(all('[data-el="design.docs.folder"] > button')[0]);
  expect(all('[data-el="design.docs.file"]').length).toBe(0);
});

test('a broken canvas opens a repair offer while another tab remains usable', async () => {
  const project = fakeProject();
  project.files.set('docs/broken.canvas', { text: '{"nodes": [], "edges": [],}', version: 'v1' });
  await act(async () => { root.render(<DocTabs client={project} />); }); await settle();
  await press(row('docs/broken.canvas'));
  expect(all('[data-el="design.docs.broken.reason"]')[0]?.textContent).toBe('There is an extra comma that prevents reading this file.');
  expect(all('[data-el="design.docs.broken.propose"]').length).toBe(1);
  expect(project.writes).toEqual([]);
  await press(row('docs/notes.puml'));
  expect(textOf('docs/notes.puml')).toBe('notes');
  expect(all('[role="tab"]').length).toBe(2);
});

test('a broken document and external version reload work in separate tabs', async () => {
  const project = fakeProject();
  project.files.set('docs/broken.canvas', { text: '{"nodes": [], "edges": [],}', version: 'v1' });
  const client = { ...project, async fetchResponse(where: string, init?: RequestInit): Promise<Response> {
    if (new URL(where, 'http://here.test').searchParams.get('action') === 'versions') {
      const { paths } = JSON.parse(String(init?.body)) as { paths: string[] };
      return Response.json({ ok: true, versions: paths.map((path) => ({ path, version: project.files.get(path)!.version })) });
    }
    return project.fetchResponse(where, init);
  } };
  await act(async () => { root.render(<DocTabs client={client} />); }); await settle();
  await press(row('docs/broken.canvas'));
  expect(all('[data-el="design.docs.broken.propose"]').length).toBe(1);
  await press(row('docs/notes.puml'));
  expect(textOf('docs/notes.puml')).toBe('notes');
  project.files.set('docs/notes.puml', { text: 'changed elsewhere', version: 'n2' });
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); }); await settle();
  expect(textOf('docs/notes.puml')).toBe('changed elsewhere');
  expect(all('[data-el="design.docs.version"]')[0]?.textContent).toContain('The changed content was loaded.');
  expect(all('[data-el="design.docs.broken.propose"]').length).toBe(1);
  expect(project.writes).toEqual([]);
});

test('creates and searches project documents from the document screen', async () => {
  const project = fakeProject();
  const client = { ...project, async fetchResponse(where: string, init?: RequestInit): Promise<Response> {
    const url = new URL(where, 'http://here.test');
    if (url.searchParams.get('action') === 'new') {
      project.files.set('docs/new.puml', { text: 'new words', version: 'v1' });
      return Response.json({ ok: true, path: 'docs/new.puml' });
    }
    if (url.searchParams.get('action') === 'search') return Response.json({ ok: true, hits: [{ path: 'docs/notes.puml', line: 1, text: 'notes' }] });
    return project.fetchResponse(where, init);
  } };
  await act(async () => { root.render(<DocTabs client={client} />); }); await settle();
  const create = all('button').find((el) => el.textContent === 'Create document');
  expect(create).toBeDefined();
  await press(create);
  expect(new URL(address).searchParams.get('path')).toBe('docs/new.puml');
  expect(row('docs/new.puml')).toBeDefined();
  const search = all('input').find((el) => el.getAttribute('aria-label') === 'Search all documents');
  expect(search).toBeDefined();
  await act(async () => { props(search!).onChange!({ target: { value: 'notes' } }); }); await settle();
  await press(all('button').find((el) => el.textContent?.includes('docs/notes.puml:1')));
  expect(new URL(address).searchParams.get('path')).toBe('docs/notes.puml');
});

test('a saved document shows no state and no save button in the tab line', async () => {
  await act(async () => { root.render(<DocTabs client={fakeProject()} />); }); await settle();
  await press(row('docs/plan.puml'));
  expect(all('[data-el="design.docs.save"]').length).toBe(0);
  await type('docs/plan.puml', 'x');
  await settle();
  expect(all('[data-el="design.docs.bar"] [data-el="design.docs.save"]').length).toBe(1);
});

test('new document action creates and opens a document in the project list', async () => {
  const project = fakeProject();
  await act(async () => { root.render(<DocTabs client={project} />); }); await settle();
  expect(host.textContent).toContain('New document');
  await press(all('button').find((el) => el.textContent === 'Create document'));
  expect(project.files.has('docs/new.md')).toBe(true);
  expect(row('docs/new.md')).toBeDefined();
  expect(new URL(address).searchParams.get('path')).toBe('docs/new.md');
});

test('one document search asks the project for matching paths and can be cleared', async () => {
  const project = fakeProject();
  await act(async () => { root.render(<DocTabs client={project} />); }); await settle();
  const search = all('input[type="search"]')[0]!;
  await act(async () => { props(search).onChange!({ target: { value: 'NOTES' } }); }); await settle();
  expect(row('docs/notes.puml')).toBeDefined();
  expect(row('docs/plan.puml')).toBeUndefined();
  await act(async () => { props(search).onChange!({ target: { value: 'missing' } }); }); await settle();
  expect(all('input[type="search"]').length).toBeGreaterThan(0);
  expect(row('docs/notes.puml')).toBeUndefined();
  await act(async () => { props(search).onChange!({ target: { value: '' } }); }); await settle();
  expect(row('docs/plan.puml')).toBeDefined();
  expect(row('docs/notes.puml')).toBeDefined();
});

test('the list shows one state word, which is its menu; a draft shows it only while it is open', async () => {
  const project = fakeProject(), sent: unknown[] = [];
  const client = { ...project, async fetchResponse(where: string, init?: RequestInit): Promise<Response> {
    const asked = new URL(where, 'http://here.test').searchParams;
    if (asked.get('action') === 'state') { sent.push([asked.get('path'), JSON.parse(String(init?.body))]); return Response.json({ ok: true, version: 'v2' }); }
    const response = await project.fetchResponse(where, init);
    if (asked.has('path')) return response;
    const body = await response.json() as { files: Array<Record<string, unknown>> };
    return Response.json({ ...body, files: body.files.map((file) => ({ ...file, status: file.path === 'docs/plan.puml' ? 'approved' : 'draft' })) });
  } };
  await act(async () => { root.render(<DocTabs client={client} />); }); await settle();
  const states = (path: string): unknown[] => [...row(path)!.closest('li')!.querySelectorAll('[data-el="design.docs.state"]')].map((el) => el.textContent);
  expect([states('docs/plan.puml'), states('docs/notes.puml')]).toEqual([['Document approved'], []]);
  await press(row('docs/notes.puml'));
  expect(states('docs/notes.puml')).toEqual(['Document draft']);
  const menu = row('docs/plan.puml')!.closest('li')!.querySelector('select')!;
  await act(async () => { props(menu).onChange!({ target: { value: 'review' } }); }); await settle();
  expect(sent).toEqual([['docs/plan.puml', { status: 'review', version: 'v1' }]]);
});
