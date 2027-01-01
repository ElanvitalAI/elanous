import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { act, Suspense } from 'react';
import { parseHTML } from 'linkedom';

// The drawing package needs a real canvas; the walk in a browser covers it. Here: what this page does with the file.
interface Board { excalidrawAPI: (api: object) => void; onChange: (elements: readonly object[], appState: object, files: object) => void; initialData: { elements: readonly object[]; libraryItems: readonly { id: string; name: string }[] }; onLibraryChange: (items: readonly object[]) => void; onLinkOpen: (element: object, event: { preventDefault: () => void }) => void }
let board: Board;
mock.module('@excalidraw/excalidraw/index.css', () => ({}));
mock.module('@excalidraw/excalidraw', () => {
  const Menu = Object.assign(() => null, { DefaultItems: { SaveAsImage: () => null, SearchMenu: () => null, Help: () => null, ChangeCanvasBackground: () => null }, Separator: () => null });
  return { Excalidraw: (props: Board) => { board = props; return <div data-testid="board"><canvas /></div>; }, MainMenu: Menu, CaptureUpdateAction: { IMMEDIATELY: 'IMMEDIATELY' }, restoreElements: (elements: readonly object[]) => elements, convertToExcalidrawElements: (elements: readonly object[]) => elements };
});
const { default: ExcalidrawDoc } = await import('./ExcalidrawDoc');
const { VIEWERS } = await import('./viewers');

const box = { id: 'a', type: 'rectangle', x: 0, version: 1, versionNonce: 1, isDeleted: false, ours: 'kept' };
let file = { text: '', version: 'v1' }, sent: string[] = [], dirty: boolean[] = [], stored: string | null = null;
const client = { fetchResponse: async (_path: string, init?: RequestInit) => {
  if (init?.method !== 'PUT') return Response.json({ ok: true, path: 'a.excalidraw', kind: 'excalidraw', ...file });
  const given = JSON.parse(String(init.body)) as { text: string; version: string };
  if (given.version !== file.version) return Response.json({ ok: false, reason: 'changed' }, { status: 409 });
  sent.push(given.text); file = { text: given.text, version: `v${sent.length + 1}` };
  return Response.json({ ok: true, version: file.version });
} } as never;
const doc = (path = 'docs/a.excalidraw') => <ExcalidrawDoc client={client} path={path} onDirty={(on) => { dirty.push(on); }} onOpen={() => {}} />;

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'localStorage', 'FontFace', 'requestAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT'] as const;
const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const set = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
let root: import('react-dom/client').Root, host: HTMLElement;

beforeEach(async () => {
  file = { text: `${JSON.stringify({ type: 'excalidraw', version: 2, elements: [box], appState: { viewBackgroundColor: '#ffffff' }, files: {} }, null, 2)}\n`, version: 'v1' }; sent = []; dirty = [];
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.defineProperty(window.document, 'fonts', { value: { add() {} }, configurable: true });
  set('window', window); set('document', window.document); set('navigator', window.navigator); set('HTMLElement', window.HTMLElement); set('Node', window.Node); set('Event', window.Event);
  stored = null; set('localStorage', { getItem: () => stored, setItem: (_key: string, value: string) => { stored = value; }, removeItem() { stored = null; } }); set('IS_REACT_ACT_ENVIRONMENT', true); set('requestAnimationFrame', () => 0);
  set('FontFace', class { load() { return Promise.resolve(this); } });
  host = window.document.getElementById('root') as unknown as HTMLElement;
  root = (await import('react-dom/client')).createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  for (const [name, was] of saved) { if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); }
});

const el = (name: string): Element | null => host.querySelector(`[data-el="design.docs.excalidraw${name}"]`);
/** Until it is so, at most three seconds. */
const until = async (so: () => boolean): Promise<void> => { for (let i = 0; i < 150 && !so(); i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 20)); }); expect(so()).toBe(true); }; // wait-reason: the save comes by itself after a moment
const show = async (): Promise<void> => { await act(async () => { root.render(doc()); }); await until(() => el('') !== null); };
const press = (on: Element, type: string): void => { on.dispatchEvent(new Event(type, { bubbles: true })); };
const draw = async (x: number): Promise<void> => { await act(async () => { press(host.querySelector('[data-testid="board"]')!, 'pointerdown'); board.onChange([{ ...box, x, version: x }], { viewBackgroundColor: '#ffffff' }, {}); }); };

test('the editor opens with UML alongside saved shapes and does not duplicate them after reopening', async () => {
  stored = JSON.stringify([{ id: 'mine', name: 'My shape', elements: [] }, { id: 'uml-class', name: 'My class', elements: [] }]);
  await show();
  expect(board.initialData.libraryItems.map((item) => item.name)).toEqual(['My shape', 'My class', 'Use case', 'State', 'Decision', 'Association', 'Directed association', 'Dependency', 'Generalization', 'Aggregation', 'Composition']);
  board.onLibraryChange(board.initialData.libraryItems);
  await act(async () => { root.render(null); });
  await show();
  expect(board.initialData.libraryItems.map((item) => item.id)).toEqual(['mine', 'uml-class', 'uml-use-case', 'uml-state', 'uml-decision', 'uml-association', 'uml-directed-association', 'uml-dependency', 'uml-generalization', 'uml-aggregation', 'uml-composition']);
});

test('looking writes nothing; a change is saved by itself, and what the package does not know stays', async () => {
  await show();
  await act(async () => { board.onChange([{ ...box, version: 4 }], { viewBackgroundColor: '#ffffff' }, {}); });
  await draw(50); await until(() => sent.length === 1);
  expect(JSON.parse(sent[0]!).elements).toEqual([{ ...box, x: 50, version: 50 }]);
  expect(dirty).not.toContain(true);
});

test('a file changed elsewhere is not written over until the person says so', async () => {
  await show(); file = { ...file, version: 'theirs' };
  await draw(60); await until(() => el('.mine') !== null);
  expect([sent.length, dirty.at(-1)]).toEqual([0, true]);
  await act(async () => { press(el('.mine')!, 'click'); }); await until(() => sent.length === 1);
  await until(() => dirty.at(-1) === false && el('.note') === null);
});

test('closing right after a stroke still saves it', async () => {
  await show(); await draw(70);
  await act(async () => { root.render(null); }); await until(() => sent.length === 1);
  expect(JSON.parse(sent[0]!).elements[0].x).toBe(70);
});

test('a damaged file is said to be one and is never written', async () => {
  file = { text: '{"type":"excalidraw","elements":[{"id":1}]}', version: 'v1' };
  await act(async () => { root.render(doc()); });
  await until(() => el('.state')?.textContent === 'This file cannot be opened as a drawing. The file is as it was.');
  await act(async () => { root.render(null); }); expect(sent).toHaveLength(0);
});

test('a board opens as its drawing; N asks the writer once and puts authored notes side by side', async () => {
  localStorage.removeItem('elanous.docs.sticky.name');
  const props = (element: Element): Record<string, (...args: any[]) => void> => (element as any)[Object.keys(element).find(key => key.startsWith('__reactProps$'))!];
  const Board = VIEWERS.board!;
  await act(async () => { root.render(<Suspense fallback={null}><Board client={client} path="docs/a.board.excalidraw" onDirty={() => {}} onOpen={() => {}} /></Suspense>); });
  await until(() => host.querySelector('[data-testid="board"]') !== null);
  expect(host.querySelectorAll('[data-el="design.docs.board.note"], textarea')).toHaveLength(0);
  let elements: readonly object[] = board.initialData.elements;
  const state = { offsetLeft: 0, offsetTop: 0, scrollX: 0, scrollY: 0, zoom: { value: 1 }, viewBackgroundColor: '#ffffff' };
  board.excalidrawAPI({ getSceneElements: () => elements, getSceneElementsIncludingDeleted: () => elements, getAppState: () => state, getFiles: () => ({}), updateScene: (update: { elements: readonly object[] }) => { elements = update.elements; } });
  const wrapper = host.querySelector('[data-el="design.docs.board.canvas"]')!;
  const canvas = wrapper.querySelector('canvas')!;
  const n = async (code = 'n') => { await act(async () => { props(wrapper).onKeyDownCapture({ key: code, code: 'KeyN', target: canvas, preventDefault() {}, stopPropagation() {} }); }); };
  (wrapper as any).getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 800 }); // not-policy: a made-up screen
  await n('ㅜ');
  const key = (value: string) => ({ key: value, nativeEvent: { isComposing: false }, preventDefault() {}, stopPropagation() {} });
  await act(async () => { props(host.querySelector('textarea')!).onChange({ target: { value: '결제는 나중에' } }); });
  await act(async () => { props(host.querySelector('textarea')!).onKeyDown(key('Enter')); });
  expect([sent.length, host.querySelector('textarea') !== null]).toEqual([0, true]);
  await act(async () => { props(host.querySelector('[data-el="design.docs.board.note"] input')!).onChange({ target: { value: 'Mina' } }); });
  const leaving = new Event('beforeunload', { cancelable: true });
  await act(async () => { window.dispatchEvent(leaving); });
  expect(leaving.defaultPrevented).toBe(true);
  await act(async () => { props(host.querySelector('textarea')!).onKeyDown(key('Tab')); });
  await act(async () => { props(host.querySelector('textarea')!).onChange({ target: { value: '다음 메모' } }); });
  await act(async () => { props(host.querySelector('textarea')!).onKeyDown(key('Enter')); });
  await until(() => sent.length > 0);
  const saved = JSON.parse(sent.at(-1)!).elements as Array<Record<string, any>>;
  const notes = saved.filter(one => one.customData?.elanous?.kind === 'sticky');
  expect([notes.map(one => [one.customData.elanous.by, saved.find(text => text.containerId === one.id)?.originalText]), notes[1]!.x > notes[0]!.x + notes[0]!.width]).toEqual([[['Mina', '결제는 나중에'], ['Mina', '다음 메모']], true]);
  expect(props(wrapper).onDoubleClickCapture).toBeUndefined();
  expect([host.querySelector('textarea'), localStorage.getItem('elanous.docs.sticky.name')]).toEqual([null, 'Mina']);
  await n();
  expect(host.querySelector('textarea')).not.toBeNull();
  await act(async () => { props(host.querySelector('textarea')!).onChange({ target: { value: 'N note' } }); });
  await act(async () => { props(host.querySelector('textarea')!).onKeyDown(key('Enter')); });
  await until(() => sent.length > 1);
  expect(JSON.parse(sent.at(-1)!).elements.filter((one: any) => one.type === 'text').map((one: any) => one.originalText)).toEqual(['결제는 나중에', '다음 메모', 'N note']);
  await n();
  let prevented = false;
  const paste = (value: string) => ({ clipboardData: { getData: () => value }, currentTarget: { selectionStart: 0, selectionEnd: 0 }, preventDefault() { prevented = true; }, stopPropagation() {} });
  await act(async () => { props(host.querySelector('textarea')!).onPaste(paste('single line')); });
  expect(prevented).toBe(false);
  const beforePaste = elements;
  const tooLong = '가'.repeat(401); // source: src/design/docs/excalidraw-ops.ts
  await act(async () => { props(host.querySelector('textarea')!).onPaste(paste(`first\n${tooLong}`)); });
  expect(prevented).toBe(true);
  expect(elements).toBe(beforePaste);
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe(`first\n${tooLong}`);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => { props(host.querySelector('textarea')!).onChange({ target: { value: '' } }); });
  await act(async () => { props(host.querySelector('textarea')!).onPaste(paste('one\r\ntwo\r\n\r\nthree\r\nfour\r\nfive')); });
  await until(() => sent.length > 2);
  expect(host.querySelector('textarea')).toBeNull();
  expect(JSON.parse(sent.at(-1)!).elements.filter((one: any) => one.type === 'text').map((one: any) => one.originalText)).toEqual(['결제는 나중에', '다음 메모', 'N note', 'one', 'two', 'three', 'four', 'five']);
});

test('a board file opens as the drawing with nothing above it; its sticky note stands once, in the menu of the board, and not for one who only looks', async () => {
  const page = async (path: string, lookOnly: boolean): Promise<{ above: number; bars: number; notes: string[] }> => {
    const Shown = VIEWERS[path.endsWith('.board.excalidraw') ? 'board' : 'excalidraw']!, by = { ...(client as object), ...(lookOnly ? { lookOnly } : {}) } as never;
    await act(async () => { root.render(null); });
    await act(async () => { root.render(<Suspense fallback={null}><Shown client={by} path={path} onDirty={() => {}} onOpen={() => {}} /></Suspense>); });
    await until(() => host.querySelector('[data-testid="board"]') !== null);
    const found: string[] = [], walk = (node: unknown): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      const one = node as { props?: { shortcut?: string; onSelect?: () => void; children?: unknown } } | null;
      if (!one?.props) return;
      if (one.props.shortcut) found.push(one.props.shortcut);
      walk(one.props.children);
    };
    walk((board as unknown as { children: unknown }).children);
    const drawing = el('')!;
    return { above: [...host.children].indexOf(drawing), bars: host.querySelectorAll('[role="toolbar"]').length, notes: found };
  };
  expect(await page('docs/a.board.excalidraw', false)).toEqual({ above: 0, bars: 0, notes: ['N'] });
  expect(await page('docs/a.board.excalidraw', true)).toEqual({ above: 0, bars: 0, notes: [] });
  expect(await page('docs/a.excalidraw', false)).toEqual({ above: 0, bars: 0, notes: [] });
});

test('a link in a drawing opens nothing', async () => {
  await show(); let stopped = false;
  await act(async () => { board.onLinkOpen({}, { preventDefault: () => { stopped = true; } }); });
  expect([stopped, el('.note')?.textContent]).toEqual([true, 'Links inside a drawing are not opened here.']);
});
