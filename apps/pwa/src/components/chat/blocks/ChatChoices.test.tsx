import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { parseHTML } from 'linkedom';
import { choicesOf, choicesSoFar, pickedLine } from '@/lib/choices';
import { ChatChoices, SayInChat, TakeToDesign } from './ChatChoices';
import { AnswerArriving } from './ChatDiagram';

const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'MutationObserver'] as const;
const before = Object.fromEntries(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
let host: HTMLElement;
let root: import('react-dom/client').Root;
let said: string[] = [];
beforeAll(async () => {
  const { window } = parseHTML('<!doctype html><html lang="ko"><body><div id="root"></div></body></html>');
  for (const key of names) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? window : key === 'navigator' ? { userAgent: '', language: 'ko-KR' } : (window as unknown as Record<string, unknown>)[key] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  root = (await import('react-dom/client')).createRoot(host);
}, 60_000);
beforeEach(async () => { said = []; await act(async () => { root.render(null); }); });
afterAll(async () => {
  await act(async () => { root.unmount(); });
  for (const key of names) { const was = before[key]; if (was) Object.defineProperty(globalThis, key, was); else Reflect.deleteProperty(globalThis, key); }
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

const colors = (name: string) => ({ name, why: 'w', colors: ['#1f6b4a', '#f2f5ee'] });
const block = (more: object = {}): string => JSON.stringify({ question: '어느 색?', choices: [colors('숲'), colors('바다'), colors('모래')], ...more });
const show = async (text: string, arriving = false): Promise<void> => { await act(async () => { root.render(<SayInChat.Provider value={(line) => { said.push(line); }}><AnswerArriving.Provider value={arriving}><ChatChoices text={text} code={<code>CODE</code>} /></AnswerArriving.Provider></SayInChat.Provider>); }); };
const at = (what: string): HTMLElement => document.querySelector(`[data-elanous-${what}]`) as HTMLElement;
const press = async (what: string): Promise<void> => { await act(async () => { at(what).dispatchEvent(new window.Event('click', { bubbles: true })); }); };
const pressed = (): (string | null)[] => [...host.querySelectorAll('[data-elanous-choice]')].map((card) => card.getAttribute('aria-pressed'));

test('one is picked, another press moves it, and the button says it in the chat once', async () => {
  await show(block());
  expect(at('choices-say').hasAttribute('disabled')).toBe(true);
  await press('choice="1"');
  await press('choice="2"');
  expect(pressed()).toEqual(['false', 'true', 'false']);
  await press('choices-say');
  expect(said).toHaveLength(1);
  expect(said[0]).toContain('«바다»');
  expect(said[0]).not.toContain('숲');
  expect(at('choices-said').textContent).toContain('바다');
  expect(at('choices-say').hasAttribute('disabled')).toBe(true);
});

test('several are picked and let go; they are named in the order of the cards', async () => {
  await show(block({ many: true }));
  await press('choice="3"');
  await press('choice="2"');
  await press('choice="1"');
  await press('choice="2"');
  await press('choices-say');
  expect(said[0]).toEndWith('«숲», «모래»');
});

test('seen large, the next one is one press away and can be picked there', async () => {
  await show(block());
  await press('choice-large="1"');
  await press('choice-next');
  expect(at('choice-full').getAttribute('aria-label')).toBe('바다');
  await press('choice-take');
  expect(at('choice-full')).toBeNull();
  expect(pressed()).toEqual(['false', 'true', 'false']);
});

test('while the answer is written nothing half is shown; what is not a list stays code', async () => {
  await show(block().slice(0, 40), true);
  expect(at('choices-writing')).not.toBeNull();
  expect(host.querySelector('[data-elanous-choice]')).toBeNull();
  await show(block().slice(0, 40));
  expect(host.textContent).toBe('CODE');
  for (const bad of ['[]', 'null', JSON.stringify({ choices: [colors('하나')] }), JSON.stringify({ choices: [colors('a'), colors('a')] }), JSON.stringify({ choices: Array.from({ length: 10 }, (_, i) => colors(String(i))) })]) expect(choicesOf(bad)).toBeNull();
});

test('finished invalid choice JSON stays text rather than a partial card', async () => {
  await show(JSON.stringify({ choices: [colors('one')] }));
  expect(host.textContent).toBe('CODE');
  expect(host.querySelector('[data-elanous-choice]')).toBeNull();
  await show(JSON.stringify({ choices: [colors('one')] }), true);
  expect(host.textContent).toBe('CODE');
});

const draft = (name: string) => ({ name, why: `${name} suits a quiet shop`, page: { theme: 'sand', first: 'nook', picture: 'salon', title: name } });

test('each page draft shows as soon as its own object has closed, and a half one does not', async () => {
  const first = `{"question":"Which draft?","about":"salon website","choices":[${JSON.stringify(draft('Oak'))},`;
  expect(choicesSoFar(first)?.choices.map((one) => one.name)).toEqual(['Oak']);
  expect(choicesSoFar(`${first.slice(0, first.indexOf('"Oak"') + 4)}`)).toBeNull();
  await show(first, true);
  expect(host.querySelectorAll('[data-elanous-choice]')).toHaveLength(1);
  expect(at('choices-making').textContent).toStartWith('첫 시안을 만들고 있습니다.');
  const two = `${first}${JSON.stringify(draft('Pine'))},{"name":"Elm","why":"still`;
  await show(two, true);
  expect([...host.querySelectorAll('[data-elanous-choice]')].map((card) => card.textContent)).toEqual([expect.stringContaining('Oak'), expect.stringContaining('Pine')]);
  expect(at('choices-making').textContent).toStartWith('두 번째 시안을 만들고 있습니다.');
  expect(host.textContent).not.toContain('Elm');
  await show(`${two.slice(0, two.lastIndexOf(',{"name"'))}]}`, true);
  expect(at('choices-making')).toBeNull();
  expect(choicesSoFar('{"choices":[{"name":"a"},{"name":"a"}]}')?.choices).toHaveLength(1);
  expect(choicesSoFar(`{"choices":[${Array.from({ length: 12 }, (_, i) => JSON.stringify({ name: String(i) })).join(',')}]}`)?.choices).toHaveLength(9);
});

test('a picture from the internet is not called, and a page draft becomes the line that makes it', () => {
  const kinds = choicesOf(JSON.stringify({ choices: [{ name: 'a', image: 'https://x.example/a.png' }, { name: 'b', image: 'file:///tmp/b.png' }, { name: 'c', image: 'data:image/svg+xml;base64,AA' }, { name: 'd', colors: ['red;x', '#fff'] }] }))!.choices.map((one) => one.picture.kind);
  expect(kinds).toEqual(['none', 'image', 'none', 'none']);
  const list = choicesOf(JSON.stringify({ about: '미용실 홈페이지', choices: [{ name: '나무결', page: { theme: 'sand', first: 'nook', picture: 'salon', title: 't' } }, { name: '«b»' }] }))!;
  expect(pickedLine(list, [0], true)).toBe('미용실 홈페이지 만들어 줘. 고른 시안: «나무결» (모래, 나란히, 미용실)');
  expect(pickedLine(list, [0, 1], true)).toBe('고른 것: «나무결», «b»');
});

test('a colour set is changed on the card; the changed colours are said and go to Design with the rest', async () => {
  const taken: unknown[] = [];
  await act(async () => { root.render(<SayInChat.Provider value={(line) => { said.push(line); }}><TakeToDesign.Provider value={async (list, picked) => { taken.push([list.choices[1]!.picture, picked]); }}><ChatChoices text={block()} code={null} /></TakeToDesign.Provider></SayInChat.Provider>); });
  await press('choice="2"');
  await press('choices-tune');
  const dot = [...host.querySelectorAll('[data-el="design.colour.palette"] [data-colour]')][5]!, hex = dot.getAttribute('data-colour')!;
  await act(async () => { dot.dispatchEvent(new window.Event('click', { bubbles: true })); });
  await press('choices-design');
  expect(taken).toEqual([[{ kind: 'colors', colors: [hex, '#f2f5ee'] }, [1]]]);
  await press('choices-say');
  expect(said[0]).toContain(`«바다» (${hex.toUpperCase()}, #F2F5EE)`);
});
