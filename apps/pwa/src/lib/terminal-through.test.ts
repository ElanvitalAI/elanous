import { afterAll, beforeAll, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { isThrough, paperPath, standOnGlass, wantThrough } from './terminal-through';

const dom = new JSDOM('<body style="background-color:rgb(251,251,253)"><div class="bg-background" id="shell" style="background-color:rgb(251,251,253)"><aside></aside><div id="cell"><div class="bg-[var(--term-bg,#000)]" id="box"><div id="host"></div></div></div><div id="card" style="background-color:rgb(255,255,255)"><div id="host2"></div></div></div></body>');
const { document } = dom.window, names = ['window', 'document', 'HTMLElement', 'getComputedStyle', 'ResizeObserver', 'requestAnimationFrame'] as const;
const before = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name)), frames: Array<() => void> = [], told: boolean[] = [];
const draw = (): void => { for (const one of frames.splice(0)) one(); };
const at = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const box = (id: string, left: number, top: number, width: number, height: number): void => { at(id).getBoundingClientRect = () => ({ left, top, width, height }) as DOMRect; };
beforeAll(() => {
  Object.assign(dom.window, { innerWidth: 100, innerHeight: 50, elanousGhostty: { showThrough: true, through: async (on: boolean) => { told.push(on); } } });
  const parts = [dom.window, document, dom.window.HTMLElement, dom.window.getComputedStyle.bind(dom.window), class { observe(): void {} unobserve(): void {} }, (run: () => void) => frames.push(run)];
  names.forEach((name, i) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: parts[i] }));
  box('box', 10, 5, 40, 45); box('host2', 60, 5, 30, 40);
});
afterAll(() => { names.forEach((name, i) => { if (before[i]) Object.defineProperty(globalThis, name, before[i]!); else delete (globalThis as Record<string, unknown>)[name]; }); });

test('the paper has a hole exactly where the terminal stands, and comes back after it', () => {
  const paper = () => document.querySelector<HTMLElement>('[data-el="terminal.paper"]'), backs = () => [document.body.style.backgroundColor, at('shell').style.backgroundColor];
  const solid = backs(); let heard = 0;
  const leave = standOnGlass(at('host')); draw();
  expect([isThrough(), paper()]).toEqual([false, null]); // a solid look: nothing changes
  wantThrough(0.8, () => { heard += 1; }); draw();
  expect([isThrough(), heard, told]).toEqual([true, 1, [true]]);
  expect(backs()).toEqual(['transparent', 'transparent']);
  expect(paper()).not.toBeNull();
  const second = standOnGlass(at('host2')); draw(); // it lies on a card: no glass can be behind it, so all stay solid
  expect([isThrough(), backs(), paper()]).toEqual([false, solid, null]);
  second(); draw(); expect(isThrough()).toBe(true);
  at('cell').style.position = 'fixed'; dom.window.dispatchEvent(new dom.window.Event('resize')); draw(); // over the whole page: the page would show, not the glass
  expect(isThrough()).toBe(false);
  at('cell').style.position = ''; dom.window.dispatchEvent(new dom.window.Event('resize')); draw();
  leave(); draw();
  expect([isThrough(), backs(), paper(), told]).toEqual([false, solid, null, [true, false, true, false, true, false]]);
});
test('one box per terminal', () => { expect(paperPath(100, 50, [{ left: 10, top: 5, width: 40, height: 45 }])).toBe('M0 0H100V50H0ZM10 5h40v45h-40Z'); });
