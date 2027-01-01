// DESIGN-FREE-CANVAS — the drawing board against the real board door: what a person does is kept, what another hand does shows, words draw.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { createDesignStore } from '../../../../../src/design/design-store';
import { createDesignBoard } from '../../../../../src/design/design-model';
import { startInTheme } from '../../../../../src/design/theme-start';
import { applyCanvasOps, framePlaces, type CanvasOp } from '../../../../../src/design/canvas-ops';
import { handleDesignBoards } from '../../../../../src/nexus/api/design-boards';
import { laidOf } from '../../../../../src/design/embeds/laid';
import { StreamIdleTimeoutError } from '../../../../../src/llm/stream-fallback';
import { takeFirstWish } from '@/lib/design/first-wish';
import { studioDoor } from '@/lib/design/studio-door';
import { DesignStudio } from './DesignStudio';
import { StudioOf } from './StudioOf';
import DesignStudioPage from '../../app/design/studio/page';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';

const kept = { window: globalThis.window, document: globalThis.document, navigator: globalThis.navigator, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event };
let root: import('react-dom/client').Root, host: HTMLElement, folder: string, answers: string[], slow = false;
const AT = '2026-12-28T00:00:00.000Z';

beforeEach(async () => {
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.navigator = window.navigator as Navigator;
  Object.defineProperty(globalThis.navigator, 'language', { value: 'ko-KR', configurable: true });
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
  folder = mkdtempSync(join(tmpdir(), 'design-studio-')); answers = []; slow = false;
});
// What the phone test puts on its window lands on the global one; it is taken away for the files that run after this one.
afterEach(async () => { await act(async () => root.unmount()); Object.assign(globalThis, kept); delete (globalThis as { matchMedia?: unknown }).matchMedia; rmSync(folder, { recursive: true, force: true }); });

const store = () => createDesignStore({ projectRoot: folder });
const board = () => store().loadBoard('icon')!;
const wait = async (ms = 30) => { await act(async () => { await new Promise((done) => setTimeout(done, ms)); }); }; // the page's own answers arrive over promises
const press = async (el: Element | null | undefined) => { await act(async () => { el!.dispatchEvent(new Event('click', { bubbles: true, cancelable: true })); }); await wait(); };
const button = (words: string) => [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === words || b.textContent === words);
const START: CanvasOp[] = [{ op: 'add-frame', id: 'one', title: '첫 시안', width: 400, height: 300, layers: [{ id: 'sky', name: '하늘', kind: 'container', at: { x: 0, y: 0, w: 400, h: 300 }, style: { fill: '#141c42' } }, { id: 'word', text: '안녕' }] }];

async function show(takeWish?: (board: string) => string): Promise<void> {
  store().saveBoard(applyCanvasOps(createDesignBoard({ id: 'icon', projectId: 'p', title: '아이콘', updatedAt: AT }), START, AT).board);
  const client = { fetchResponse: async (path: string, init?: RequestInit) => handleDesignBoards(new Request(`http://x${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }), askEdit: async () => { if (slow) throw new StreamIdleTimeoutError(45_000); return answers.shift() ?? ''; } }) };
  const door = studioDoor(client as never, 'icon');
  const first = await door.look();
  await act(async () => { root.render(<DesignStudio board={first!} door={door} {...(takeWish ? { takeWish } : {})} />); });
}

test('the studio route keeps Escape and saves a long figure through the board door', async () => {
  const initial = applyCanvasOps(createDesignBoard({ id: 'icon', projectId: 'p', title: 'Figures', updatedAt: AT }), [{ op: 'add-frame', id: 'one', title: 'One', width: 400, height: 300, layers: [
    { id: 'word', kind: 'text', text: '12', at: { x: 0, y: 0, w: 50, h: 24 } },
    { id: 'next', kind: 'text', text: 'Next', at: { x: 0, y: 30, w: 100, h: 24 } },
  ] }], AT).board;
  store().saveBoard(initial);
  const client = { fetchResponse: async (path: string, init?: RequestInit) => handleDesignBoards(new Request(`http://x${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) }) };
  await act(async () => { root.render(<SearchParamsContext.Provider value={new URLSearchParams('board=icon')}><DaemonContext.Provider value={{ client } as never}><DesignStudioPage /></DaemonContext.Provider></SearchParamsContext.Provider>); });
  await wait(100);
  expect(host.querySelector('[data-el="design.studio.stage"]')).toBeTruthy();
  const open = async () => {
    const target = host.querySelector('[data-el="design.studio.frame"] svg [data-layer-id="word"]');
    expect(target).toBeTruthy();
    await act(async () => { target!.dispatchEvent(new Event('dblclick', { bubbles: true, cancelable: true })); });
    expect(host.querySelector('[data-el="design.studio.write"]')).toBeTruthy();
  };
  const props = () => Object.entries(host.querySelector('[data-el="design.studio.write"]')!).find(([key]) => key.startsWith('__reactProps'))![1] as { onChange(e: unknown): void; onKeyDown(e: unknown): void; onBlur(): void };
  await open();
  const editor = host.querySelector<HTMLTextAreaElement>('[data-el="design.studio.write"]')!;
  expect([editor.parentElement!.style.width, editor.parentElement!.style.height, editor.style.maxHeight, editor.style.overflow]).toEqual(['50px', '24px', '100%', 'auto']);
  await act(async () => props().onChange({ target: { value: 'discard this' } }));
  await act(async () => props().onKeyDown({ key: 'Escape', nativeEvent: { isComposing: false }, stopPropagation() {} }));
  await wait();
  expect(board().frames[0]!.layers[0]!.text).toBe('12');
  await open();
  const figure = '123456789012345678901234567890';
  await act(async () => props().onChange({ target: { value: figure } }));
  await act(async () => props().onBlur());
  await wait(100);
  expect(board().frames[0]!.layers.map((l) => [l.text, l.at!.h, l.at!.y])).toEqual([[figure, 24, 0], ['Next', 24, 30]]);
  expect(host.querySelector('[data-el="design.studio.frame"] foreignObject')?.textContent).toBe(figure);
});

test('an AI that answers too late is said in plain words, and the words stay in the box', async () => {
  slow = true; await show(() => '빵집 첫 화면'); await wait(60);
  expect(host.querySelector('[data-el="design.studio.talk"]')!.textContent).toContain('AI 의 답이 너무 오래 걸렸습니다. 다시 해 주세요.');
  expect(host.textContent).not.toContain('idle timeout');
});

test('what was asked on the Design home is drawn once when the board opens, in front of the person', async () => {
  const shelf = new Map([['design.first-wish:icon', '빵집 첫 화면']]);
  const store1 = { getItem: (k: string) => shelf.get(k) ?? null, setItem: (k: string, v: string) => { shelf.set(k, v); }, removeItem: (k: string) => { shelf.delete(k); } };
  answers = [JSON.stringify({ say: '첫 화면을 그렸습니다.', ops: [{ op: 'add-frame', id: 'home', title: '빵집', width: 390, height: 844, layers: [{ id: 'bread', text: '소금빵', at: { x: 20, y: 20, w: 200, h: 24 } }] }] })];
  await show((id) => takeFirstWish(id, store1)); await wait(60);
  expect(host.querySelector('[data-el="design.studio.talk"]')!.textContent).toContain('빵집 첫 화면첫 화면을 그렸습니다.');
  expect(board().frames.map((f) => [f.id, f.width])).toEqual([['one', 400], ['home', 390]]);
  expect(shelf.size).toBe(0); // opening the page again draws nothing
});

test('a screen that becomes a wider device moves the screens beside it on', async () => {
  await show();
  store().saveBoard(applyCanvasOps(board(), [{ op: 'copy-frame', frame: 'one', id: 'two', title: '둘째' }], AT).board); await wait(1700);
  const x = (id: string) => framePlaces(board()).find((p) => p.id === id)!.x, between = x('two') - x('one') - 400;
  await press(host.querySelector('[data-el="design.studio.frame-row"]'));
  const choice = host.querySelector('[data-el="design.studio.device"]') as HTMLSelectElement;
  await act(async () => { for (const o of choice.querySelectorAll('option')) o.removeAttribute('selected'); choice.querySelector('option[value="ipad-11"]')!.setAttribute('selected', ''); choice.dispatchEvent(new Event('change', { bubbles: true })); }); await wait();
  expect(x('two') - x('one') - 834).toBe(between);
});

test('a phone screen that became a tablet is offered to the AI for a new arrangement; the talk shows what was pressed', async () => {
  await show();
  await press(host.querySelector('[data-el="design.studio.frame-row"]'));
  const choice = host.querySelector('[data-el="design.studio.device"]') as HTMLSelectElement;
  expect(host.querySelector('[data-el="design.studio.lay-out"]')).toBeNull();
  await act(async () => { for (const o of choice.querySelectorAll('option')) o.removeAttribute('selected'); choice.querySelector('option[value="ipad-11"]')!.setAttribute('selected', ''); choice.dispatchEvent(new Event('change', { bubbles: true })); }); await wait(100);
  answers = [JSON.stringify({ say: '두 단으로 놓았습니다.', ops: [{ op: 'set-layer', frame: 'one', layer: 'word', at: { x: 420 } }] })];
  await press(host.querySelector('[data-el="design.studio.lay-out"]')); await wait(60);
  const talk = host.querySelector('[data-el="design.studio.talk"]')!.textContent!;
  expect(talk).toContain('이 크기에 맞게 다시 배치두 단으로 놓았습니다.');
  expect(talk).not.toContain('Frame "one"');
  expect(board().frames[0]!.layers.find((l) => l.id === 'word')!.at!.x).toBe(420);
  expect(host.querySelector('[data-el="design.studio.lay-out"]')).toBeNull();
});

test('layers are listed front first; hide, order, copy and undo are kept in the project', async () => {
  await show();
  const names = () => [...host.querySelectorAll('[data-el="design.studio.layer"]')].map((e) => e.textContent);
  expect(names()).toEqual(['안녕', '하늘']);
  await press(host.querySelector('[data-layer-id="word"][data-el="design.studio.layer"]'));
  await press(button('뒤로'));
  expect(names()).toEqual(['하늘', '안녕']);
  await press(button('레이어 숨기기'));
  expect(board().frames[0]!.layers.map((l) => [l.id, l.hidden === true])).toEqual([['word', false], ['sky', true]]);
  await press(button('되돌리기'));
  expect(board().frames[0]!.layers.some((l) => l.hidden)).toBe(false);
  await press(host.querySelector('[data-el="design.studio.frame-row"]'));
  await press(button('복제'));
  expect(board().frames).toHaveLength(2);
  await press(button('이 시안으로 확정'));
  expect(board().frames.map((f) => f.picked === true)).toEqual([false, true]);
  expect(host.textContent).toContain('✓ 확정한 시안');
});

test('what a terminal at headquarters changes shows by itself', async () => {
  await show();
  store().saveBoard(applyCanvasOps(board(), [{ op: 'set-layer', frame: 'one', layer: 'word', text: '본부에서 바꿈' }, { op: 'copy-frame', frame: 'one', title: '둘째' }], '2026-12-28T00:01:00.000Z').board);
  await wait(1500);
  expect(host.querySelectorAll('[data-el="design.studio.frame"]')).toHaveLength(2);
  expect(host.querySelector('[data-el="design.studio.stage"]')!.textContent).toContain('본부에서 바꿈');
});

test('words draw a draft; a wrong answer says so and gives the words back', async () => {
  await show();
  const say = async (text: string) => {
    const box = host.querySelector<HTMLTextAreaElement>('[data-el="design.studio.wish"]')!;
    const props = Object.entries(box).find(([k]) => k.startsWith('__reactProps'))![1] as { onChange(e: unknown): void };
    await act(async () => props.onChange({ target: { value: text } }));
    const form = box.parentElement!, on = Object.entries(form).find(([k]) => k.startsWith('__reactProps'))![1] as { onSubmit(e: unknown): void };
    await act(async () => on.onSubmit({ preventDefault() {} })); await wait(60);
  };
  answers = [JSON.stringify({ say: '밤 시안을 옆에 두었습니다.', ops: [{ op: 'copy-frame', frame: 'one', id: 'night', title: '밤' }] })];
  await say('밤으로 하나 더');
  expect(host.textContent).toContain('밤 시안을 옆에 두었습니다.');
  expect(board().frames.map((f) => f.id)).toEqual(['one', 'night']);
  answers = ['?', '?'];
  await say('이건 안 됨');
  expect(host.textContent).toContain('되지 않았습니다');
  expect(board().frames).toHaveLength(2);
});

test('a colour is chosen from the palettes and by its code, and the same colour changes in every place', async () => {
  await show();
  await press(host.querySelector('[data-layer-id="sky"][data-el="design.studio.layer"]'));
  await press(host.querySelector('[data-el="design.studio.colour"]'));
  const panel = () => host.querySelector('[data-el="design.colour"]')!;
  const was = board().frames[0]!.layers.find((l) => l.id === 'sky')!.style!.fill!;
  const dot = [...panel().querySelectorAll('[data-el="design.colour.palette"] [data-colour]')].find((d) => d.getAttribute('data-colour') !== was)!;
  await press(dot);
  expect(board().frames[0]!.layers.find((l) => l.id === 'sky')!.style!.fill).toBe(dot.getAttribute('data-colour')!);
  await press(button('파스텔'));
  expect(panel().textContent).toContain('이 판에서 쓴 색');
  const code = panel().querySelector('[data-el="design.colour.code"]')!, on = Object.entries(code).find(([k]) => k.startsWith('__reactProps'))![1] as { onChange(e: unknown): void };
  await act(async () => on.onChange({ target: { value: 'rgb(1 2 3)' } }));
  const again = Object.entries(code).find(([k]) => k.startsWith('__reactProps'))![1] as { onKeyDown(e: unknown): void };
  await act(async () => again.onKeyDown({ key: 'Enter' })); await wait();
  expect(board().frames[0]!.layers.find((l) => l.id === 'sky')!.style!.fill).toBe('#010203');
});

test('icon search adds a path layer that takes colour, and Make it real adds a frame beside the wireframe', async () => {
  await show();
  await press(button('아이콘 넣기'));
  const search = host.querySelector<HTMLInputElement>('[data-el="design.studio.icon-panel"] input[type="search"]')!;
  const props = Object.entries(search).find(([k]) => k.startsWith('__reactProps'))![1] as { onChange(e: unknown): void };
  await act(async () => props.onChange({ target: { value: 'Heart' } }));
  const heartBtn = host.querySelector<HTMLButtonElement>('[data-el="design.studio.icon-panel"] button[title="Heart"]');
  expect(heartBtn).toBeTruthy();
  await press(heartBtn);
  const iconLayer = board().frames[0]!.layers.find((l) => l.name === 'Heart');
  expect(iconLayer?.shape?.paths.length).toBeGreaterThan(0);

  await press(host.querySelector('[data-el="design.studio.frame-row"]'));
  answers = [JSON.stringify({
    say: '실제 화면을 옆에 만들었습니다.',
    ops: [{ op: 'add-frame', id: 'real-one', title: '첫 시안 실제', width: 400, height: 300, fill: '#0f172a', layers: [{ id: 'real-word', text: '안녕', style: { color: '#ffffff' } }] }],
  })];
  await press(host.querySelector('[data-el="design.studio.make-real"]'));
  expect(board().frames.map((f) => f.id)).toEqual(['one', 'real-one']);
  expect(board().frames[0]!.layers.some((l) => l.text === '안녕')).toBe(true);
});

test('a new page is empty, a frame moves to it, and the document gets a name of its own', async () => {
  await show();
  const frames = () => [...host.querySelectorAll('[data-el="design.studio.frame"]')].map((f) => f.getAttribute('data-frame-id'));
  expect(frames()).toEqual(['one']);
  await press(host.querySelector('[data-el="design.studio.page-add"]'));
  expect(frames()).toEqual([]);
  const pages = () => [...host.querySelectorAll('[data-el="design.studio.page"]')];
  expect(pages().map((p) => p.textContent)).toEqual(['페이지 1', '페이지 2']);
  await press(pages()[0]!);
  await press(host.querySelector('[data-el="design.studio.frame-row"]'));
  const select = host.querySelector('[data-el="design.studio.frame-page"]')!, on = Object.entries(select).find(([k]) => k.startsWith('__reactProps'))![1] as { onChange(e: unknown): void };
  await act(async () => on.onChange({ target: { value: board().pages![1]!.id } })); await wait();
  expect(board().frames[0]!.page).toBe(board().pages![1]!.id);
  expect(frames()).toEqual(['one']);
});

test('the check is one button of the board: a finding goes to its layer, all repairs are one step, and one undo takes them back', async () => {
  await show();
  store().saveBoard(applyCanvasOps(board(), [{ op: 'set-layer', frame: 'one', layer: 'word', style: { color: '#1a2350' } }, { op: 'add-layer', frame: 'one', layer: { id: 'go', kind: 'button', text: '시작', at: { x: 20, y: 200, w: 60, h: 18 }, style: { fill: '#ffffff', color: '#111111' } } }], AT).board);
  await wait(1500);
  const rows = () => [...host.querySelectorAll('[data-el="design.studio.check.row"]')].map((e) => [e.getAttribute('data-kind'), e.getAttribute('data-layer-id')]);
  expect(host.querySelector('[data-el="design.studio.check-panel"]')).toBeNull();
  await press(host.querySelector('[data-el="design.studio.check"]'));
  expect(rows()).toEqual([['contrast', 'word'], ['small-target', 'go']]);
  expect([...host.querySelectorAll('[data-el="design.studio.fault"]')].map((e) => e.getAttribute('data-layer-id')).sort()).toEqual(['go', 'word']);
  await press(host.querySelector('[data-el="design.studio.check.row"][data-layer-id="go"]'));
  expect(host.querySelector('[data-el="design.studio.layer"][data-layer-id="go"]')!.getAttribute('aria-pressed')).toBe('true');
  await press(host.querySelector('[data-el="design.studio.check.repair-all"]'));
  expect(rows()).toEqual([]);
  expect(host.querySelector('[data-el="design.studio.check-panel"]')!.textContent).toContain('고칠 것이 없습니다.');
  expect(board().frames[0]!.layers.find((l) => l.id === 'go')!.at!.h).toBe(24);
  await press(button('되돌리기'));
  expect(rows()).toHaveLength(2);
});

test('several layers: one change for all of them is one step back, and redo brings it again', async () => {
  await show();
  const pick = async (id: string, shift = false) => { await act(async () => { host.querySelector(`[data-layer-id="${id}"][data-el="design.studio.layer"]`)!.dispatchEvent(Object.assign(new Event('click', { bubbles: true, cancelable: true }), { shiftKey: shift })); }); await wait(); };
  await pick('sky'); await pick('word', true);
  expect(host.querySelector('[data-el="design.studio.several"]')!.textContent).toBe('2개 선택됨');
  expect(host.querySelectorAll('[data-el="design.studio.selection"]')).toHaveLength(2);
  await press(button('아래 맞춤') ?? host.querySelector('[data-el="design.studio.align-bottom"]'));
  const feet = () => board().frames[0]!.layers.map((l) => l.at!.y + l.at!.h);
  expect(feet()).toEqual([300, 300]);
  const key = async (name: string, more: object = {}) => { await act(async () => { host.querySelector('[data-el="design.studio.stage"]')!.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true, cancelable: true }), { key: name, ...more })); }); await wait(); };
  await key('ArrowUp');
  expect(feet()).toEqual([299, 299]);
  await key('Delete');
  expect(board().frames[0]!.layers).toHaveLength(0);
  await press(host.querySelector('[data-el="design.studio.undo"]'));
  expect(feet()).toEqual([299, 299]);
  await press(host.querySelector('[data-el="design.studio.redo"]'));
  expect(board().frames[0]!.layers).toHaveLength(0);
});

test('a frame is added for a device, and another device keeps the layout of a drawn one', async () => {
  await show();
  await press(button('시안 넣기'));
  await press(host.querySelector('[data-el="design.studio.screen"][data-screen-id="iphone-pro"]'));
  expect(board().frames.map((f) => [f.width, f.height, f.device])).toEqual([[400, 300, board().frames[0]!.device], [402, 874, 'mobile']]);
  expect(host.querySelector('[data-el="design.studio.screens"]')).toBeNull();
  await press(host.querySelector('[data-el="design.studio.frame-row"]'));
  expect(host.querySelectorAll('[data-el="design.studio.picture-scale"]')).toHaveLength(3);
  expect(host.querySelector('[data-el="design.studio.picture-sheet"]')).toBeNull(); // one drawn screen is no sheet
  const choice = host.querySelector('[data-el="design.studio.device"]') as HTMLSelectElement;
  await act(async () => { for (const o of choice.querySelectorAll('option')) o.removeAttribute('selected'); choice.querySelector('option[value="iphone-max"]')!.setAttribute('selected', ''); choice.dispatchEvent(new Event('change', { bubbles: true })); }); await wait();
  expect(board().frames[0]).toMatchObject({ width: 440, height: 956 });
  expect(board().frames[0]!.layers[0]!.at).toMatchObject({ x: 0, y: 0, w: 440, h: 956 });
});

test('a screen named by its device takes the name of the next device, and a wide original lands inside a narrow screen', async () => {
  await show();
  await act(async () => { store().saveBoard(applyCanvasOps(board(), [{ op: 'set-layer', frame: 'one', layer: 'sky', at: { x: 0, y: 0, w: 700, h: 100 } }, { op: 'make-main', frame: 'one', layer: 'sky' }], AT).board); }); await wait(1700);
  await press(button('시안 넣기'));
  await press(host.querySelector('[data-el="design.studio.screen"][data-screen-id="iphone-pro"]'));
  expect(board().frames[1]!.title).toBe('iPhone 17 · 17 Pro');
  await press(button('부품'));
  await press(host.querySelector('[data-el="design.studio.own-part"]'));
  expect(board().frames[1]!.layers.find((l) => l.of === 'sky')!.at).toMatchObject({ x: 0, y: 387, w: 700 });
  await press(host.querySelectorAll('[data-el="design.studio.frame-row"]')[1]!);
  const choice = host.querySelector('[data-el="design.studio.device"]') as HTMLSelectElement;
  await act(async () => { for (const o of choice.querySelectorAll('option')) o.removeAttribute('selected'); choice.querySelector('option[value="iphone-max"]')!.setAttribute('selected', ''); choice.dispatchEvent(new Event('change', { bubbles: true })); }); await wait();
  expect(board().frames[1]).toMatchObject({ width: 440, title: 'iPhone 17 Pro Max' });
  expect(board().frames[1]!.layers.find((l) => l.of === 'sky')!.at).toMatchObject({ x: 0, w: 700 });
});

const hand = async (el: Element, type: string, x: number, y: number, more: object = {}) => { await act(async () => { el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y, ...more })); }); };
const drawn = (id: string) => host.querySelector(`[data-el="design.studio.frame"] svg [data-layer-id="${id}"], [data-el="design.studio.frame"] [data-layer-id="${id}"]:not([data-el])`)!;
const stage = () => host.querySelector('[data-el="design.studio.stage"]')!;

test('a layer without a shadow gets one with «+», its numbers open, and «−» takes it away', async () => {
  await show();
  await press(host.querySelector('[data-layer-id="sky"][data-el="design.studio.layer"]'));
  const fields = () => [...host.querySelectorAll('input')].map((l) => l.getAttribute('aria-label')).filter((l) => l?.startsWith('그림자'));
  expect(fields()).toHaveLength(0);
  await press(button('그림자 넣기'));
  expect(board().frames[0]!.layers[0]!.style!.shadow).toEqual({ x: 0, y: 8, blur: 16, colour: '#0f172a33' });
  expect(fields().join(' ')).toContain('그림자 X 그림자 Y 그림자 흐림');
  await press(button('그림자 빼기'));
  expect(board().frames[0]!.layers[0]!.style).toEqual({ fill: '#141c42' });
});

test('⌘ takes the child of a chosen group; ⌥ and a drag make a copy that one undo takes back', async () => {
  await show();
  await act(async () => { store().saveBoard(applyCanvasOps(board(), [{ op: 'group-layers', frame: 'one', layers: ['sky', 'word'], id: 'both' }], AT).board); }); await wait(1700);
  await press(host.querySelector('[data-layer-id="both"][data-el="design.studio.layer"]'));
  const chosen = () => [...host.querySelectorAll('[data-el="design.studio.selection"]')].map((e) => e.getAttribute('data-layer-id'));
  expect(chosen()).toEqual(['both']);
  await hand(drawn('word'), 'pointerdown', 50, 50, { metaKey: true }); await hand(stage(), 'pointerup', 50, 50);
  expect(chosen()).toEqual(['word']);
  const inside = () => board().frames[0]!.layers[0]!.children!.map((l) => [l.text ?? l.name, l.at!.x]);
  const before = inside();
  await hand(drawn('word'), 'pointerdown', 50, 50, { altKey: true }); await hand(stage(), 'pointermove', 90, 50, { altKey: true, metaKey: true }); await hand(stage(), 'pointerup', 90, 50); await wait();
  expect(inside()).toHaveLength(3);
  expect(inside().filter(([text]) => text === '안녕')[0]).toEqual(before[1]!);
  expect(chosen()).toHaveLength(1); expect(chosen()[0]).not.toBe('word');
  await press(host.querySelector('[data-el="design.studio.undo"]'));
  expect(inside()).toEqual(before);
});

test('a layer becomes the original; its copy follows, says whose copy it is, and leads back', async () => {
  await show();
  await press(host.querySelector('[data-layer-id="sky"][data-el="design.studio.layer"]'));
  await press(button('컴포넌트로 만들기'));
  expect(host.querySelector('[data-el="design.studio.part-link"]')!.textContent).toBe('원본 · 아직 사본 없음');
  await press(button('부품'));
  await press(host.querySelector('[data-el="design.studio.own-part"]'));
  const copy = () => board().frames[0]!.layers.find((l) => l.of === 'sky')!;
  expect(copy().at).toMatchObject({ x: 0, y: 0, w: 400, h: 300 });
  expect(host.querySelector('[data-el="design.studio.part-link"]')!.textContent).toBe('하늘 사본');
  await press(button('원본으로 가기'));
  expect(host.querySelector('[data-el="design.studio.part-link"]')!.textContent).toBe('원본 · 사본 1개가 함께 바뀜');
  await press(button('그림자 넣기'));
  expect(copy().style!.shadow).toEqual(board().frames[0]!.layers[0]!.style!.shadow!);
  expect(host.querySelectorAll('[data-el="design.studio.part-mark"]')).toHaveLength(3); // two in the list, one beside the values
});

test('on a phone the tools are one row under the board, and what they open stands under it', async () => {
  Object.assign(globalThis.window, { matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }) });
  await show(); await wait();
  const bar = (name: string) => host.querySelector(`[data-el="design.studio.bar.${name}"]`);
  expect(host.querySelector('header [data-el="design.studio.add-frame"]')).toBeNull();
  await press(bar('layers'));
  expect(host.querySelector('[data-el="design.studio.layers"]')!.className).toContain('flex-col');
  await press(host.querySelector('[data-layer-id="sky"][data-el="design.studio.layer"]'));
  await press(bar('say'));
  expect(host.querySelector('[data-el="design.studio.layers"]')!.className).toContain('hidden');
  expect(host.querySelector('[data-el="design.studio.props"]')!.className).toContain('hidden');
  expect(host.querySelector('[data-el="design.studio.talk"]')!.className).not.toContain('hidden');
  await press(bar('copy'));
  expect(board().frames[0]!.layers).toHaveLength(3);
  await press(bar('add'));
  await press(button('글자 넣기') ?? host.querySelector('[data-el="design.studio.bar.tools"] button:nth-of-type(2)'));
  expect(board().frames[0]!.layers).toHaveLength(4);
  expect(bar('tools')).toBeNull();
});

test('a note stands on what is chosen, its mark leads to it, and it is finished or taken away in one step', async () => {
  await show();
  await press(host.querySelector('[data-layer-id="sky"][data-el="design.studio.layer"]'));
  await press(host.querySelector('[data-el="design.studio.notes-toggle"]'));
  const field = host.querySelector('[data-el="design.studio.note.text"]') as HTMLTextAreaElement;
  expect(field.getAttribute('placeholder')).toBe('«하늘»에 메모');
  Object.defineProperty(field, 'value', { configurable: true, writable: true, value: '더 어둡게' });
  await act(async () => { field.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); await wait();
  expect(board().layerNotes).toMatchObject([{ frameId: board().frames[0]!.id, layerId: 'sky', text: '더 어둡게', status: 'open' }]);
  expect(host.querySelectorAll('[data-el="design.studio.note-pin"]')).toHaveLength(1);
  await press(host.querySelector('[data-el="design.studio.frame-row"]'));
  await press(host.querySelector('[data-el="design.studio.note-pin"]'));
  expect(host.querySelector('[data-layer-id="sky"][data-el="design.studio.layer"]')!.getAttribute('aria-pressed')).toBe('true');
  await press(host.querySelector('[data-el="design.studio.note.done"]'));
  expect(board().layerNotes![0]!.status).toBe('done');
  expect(host.querySelector('[data-el="design.studio.note-pin"]')).toBeNull();
});

test('the assistant does a note: it is done when the drawing changed, one undo takes both back; without a change it stays open', async () => {
  await show();
  await act(async () => { store().saveBoard(applyCanvasOps(board(), [{ op: 'add-note', id: 'n', frame: 'one', layer: 'sky', text: '더 밝게' }], '2026-12-28T00:01:00.000Z').board); }); await wait(1500);
  await press(host.querySelector('[data-el="design.studio.note-pin"]'));
  answers.push('{"say":"이미 밝습니다.","ops":[]}');
  await press(host.querySelector('[data-el="design.studio.note.ask"]')); await wait(60);
  expect(host.querySelector('[data-el="design.studio.note.left"]')!.textContent).toContain('이미 밝습니다.');
  expect(board().layerNotes![0]!.status).toBe('open');
  answers.push('{"say":"하늘을 밝게 했습니다.","ops":[{"op":"set-layer","frame":"one","layer":"sky","style":{"fill":"#8ec5ff"}}]}');
  await press(host.querySelector('[data-el="design.studio.note.ask"]')); await wait(60);
  expect(board().layerNotes![0]!.status).toBe('done');
  expect(host.querySelector('[data-el="design.studio.note.did"]')!.textContent).toContain('하늘을 밝게 했습니다.');
  await press(host.querySelector('[data-el="design.studio.note.undo"]')); await wait(60);
  expect([board().layerNotes![0]!.status, board().frames[0]!.layers.find((l) => l.id === 'sky')!.style!.fill]).toEqual(['open', '#141c42']);
});

test('opening a style shows name, colours and sample, and the back action returns to the originating context', async () => {
  const started = startInTheme('Nordic Ink', { bg: '#f8fafc', fg: '#0f172a', accent: '#2563eb' }, 'en', AT)!;
  store().saveBoard({ ...createDesignBoard({ id: 'style-c2', projectId: 'alpha-proj', title: started.title, updatedAt: AT }), frames: started.frames });
  const client = {
    fetchResponse: async (path: string, init?: RequestInit) => {
      const parsed = new URL(`http://x${path}`);
      return handleDesignBoards(new Request(`http://x${path}`, init), parsed.pathname, {
        resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }),
        projectFolder: (id: string) => (id === 'alpha-proj' ? folder : null),
      });
    },
  };
  await act(async () => {
    root.render(
      <SearchParamsContext.Provider value={new URLSearchParams('board=style-c2&project=alpha-proj')}>
        <DaemonContext.Provider value={{ client } as never}><DesignStudioPage /></DaemonContext.Provider>
      </SearchParamsContext.Provider>,
    );
  });
  await wait(80);
  expect(host.querySelector('[data-el="design.studio.title"]')?.textContent?.trim()).toBe('Nordic Ink');
  const styleFrames = [...host.querySelectorAll('[data-el="design.studio.frame"]')];
  expect(styleFrames).toHaveLength(2);
  expect(styleFrames.every((frame) => frame.querySelector('svg') !== null)).toBe(true);
  await press(host.querySelector('[data-el="design.studio.colour"]'));
  const palette = [...host.querySelectorAll('[data-el="design.colour"] [data-colour]')].map((el) => el.getAttribute('data-colour')?.toLowerCase());
  expect(palette).toContain('#f8fafc');
  expect(palette).toContain('#0f172a');
  expect(palette).toContain('#2563eb');
  expect(host.querySelector('[data-el="design.studio.leave"]')?.getAttribute('href')).toBe('/design?project=alpha-proj');

  // Default (no project) keeps /design.
  await act(async () => {
    root.render(
      <SearchParamsContext.Provider value={new URLSearchParams('board=style-c2')}>
        <DaemonContext.Provider value={{ client } as never}><DesignStudioPage /></DaemonContext.Provider>
      </SearchParamsContext.Provider>,
    );
  });
  await wait(80);
  expect(host.querySelector('[data-el="design.studio.leave"]')?.getAttribute('href')).toBe('/design');

  // Missing board still returns to the originating project.
  await act(async () => {
    root.render(
      <DaemonContext.Provider value={{ client } as never}><StudioOf id="no-such-board" project="alpha-proj" /></DaemonContext.Provider>,
    );
  });
  await wait(80);
  expect(host.querySelector('[data-el="design.studio.leave"]')?.getAttribute('href')).toBe('/design?project=alpha-proj');

  // Custom leave context (e.g. a room) returns via the callback.
  let left = 0;
  await act(async () => {
    root.render(
      <DaemonContext.Provider value={{ client } as never}><StudioOf id="style-c2" project="alpha-proj" leave={{ go: () => { left += 1; }, words: 'Back to the room' }} /></DaemonContext.Provider>,
    );
  });
  await wait(80);
  await press(host.querySelector('[data-el="design.studio.leave"]'));
  expect(left).toBe(1);
});

test('a laid logo: the panel sets how it lies, and a copy takes the original and its surface along', async () => {
  const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  await show();
  store().saveBoard(applyCanvasOps(board(), [{ op: 'add-layer', frame: 'one', layer: { id: 'mark', name: 'mark', kind: 'image', imageSrc: dot, at: { x: 40, y: 30, w: 120, h: 80 } } }], AT).board);
  await wait(1500); // the page's next look shows what another hand drew
  await press(host.querySelector('[data-el="design.studio.layer"][data-layer-id="mark"]'));
  expect(host.querySelector('[data-el="design.studio.corner-handle"]')).toBeNull();
  await press(host.querySelector('[data-el="design.studio.corners-toggle"]'));
  expect(host.querySelectorAll('[data-el="design.studio.corner-handle"]')).toHaveLength(4);
  expect(host.querySelector('[data-el="design.studio.handle"]')).toBeNull();
  await press([...host.querySelectorAll('[data-el="design.studio.lay-print"] button')].at(-1));
  await wait(300);
  const laid = board().frames[0]!.layers.find((l) => l.id === 'mark')!;
  expect(laidOf(laid)).toMatchObject({ printed: true, fit: 'inside', w: 120, h: 80 });
  const put = new Map<string, string>(), copy = Object.assign(new Event('copy', { bubbles: true, cancelable: true }), { clipboardData: { setData: (kind: string, text: string) => put.set(kind, text) } });
  await act(async () => { host.querySelector('[data-el="design.studio.stage"]')!.dispatchEvent(copy); });
  const taken = [...put.values()].find((text) => text.startsWith('{'))!, [one] = (JSON.parse(taken) as { layers: { surface?: { printed?: boolean }; imageSrc?: string }[] }).layers;
  expect([one!.surface?.printed, one!.imageSrc]).toEqual([true, dot]);
});

test('changes an existing perspective logo blend and keeps it across save and reopen', async () => {
  const initial = applyCanvasOps(createDesignBoard({ id: 'icon', projectId: 'p', title: 'Mockup', updatedAt: AT }), [{
    op: 'add-frame', id: 'one', title: 'Photo Frame', width: 400, height: 300,
    layers: [{
      id: 'logo', name: 'Logo', kind: 'image',
      imageSrc: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      at: { x: 40, y: 30, w: 120, h: 80 },
      style: { fit: 'contain', corners: [{ x: 40, y: 30 }, { x: 160, y: 30 }, { x: 160, y: 110 }, { x: 40, y: 110 }], blend: 'multiply', opacity: 0.7 },
    }],
  }], AT).board;
  store().saveBoard(initial);
  const client = { fetchResponse: async (path: string, init?: RequestInit) => handleDesignBoards(new Request(`http://x${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) }) };
  const door = studioDoor(client as never, 'icon');
  const first = await door.look();
  await act(async () => { root.render(<DesignStudio board={first!} door={door} />); });

  await press(host.querySelector('[data-el="design.studio.layer"][data-layer-id="logo"]'));
  expect((host.querySelector('[data-el="design.studio.blend"]') as HTMLSelectElement).value).toBe('multiply');

  await act(async () => {
    const sel = host.querySelector('[data-el="design.studio.blend"]') as HTMLSelectElement;
    const screenOpt = sel.querySelector('option[value="screen"]') as HTMLOptionElement;
    screenOpt.selected = true;
    Object.defineProperty(sel, 'value', { value: 'screen', configurable: true });
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await wait(80);
  const reopened = await studioDoor(client as never, 'icon').look();
  expect(reopened!.frames[0]!.layers[0]!.style?.blend).toBe('screen');
  expect(reopened!.frames[0]!.layers[0]!.style?.corners).toEqual([{ x: 40, y: 30 }, { x: 160, y: 30 }, { x: 160, y: 110 }, { x: 40, y: 110 }]);
});
