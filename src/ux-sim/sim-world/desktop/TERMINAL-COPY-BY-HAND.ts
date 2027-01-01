// TERMINAL-COPY-BY-HAND — text a person marks in a terminal of the app is in the clipboard of the computer they sit at (CEO 12-29).
//
// S: he works in els over ssh, Claude Code inside. Both take the mouse, mark the text themselves and copy it with OSC 52.
// Q: does that copy reach his clipboard, does Shift + drag mark text all the same, is a right-click ever without an answer, and can a
//    program copy when he did nothing, or read what he has in the clipboard?
// A: browser events on the real terminal with the real Ghostty core; the program is played by the bytes els writes.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { GhosttyRuntime } from '../../../../apps/pwa/src/components/terminal/ghostty/core';
import { GhosttyTerminal } from '../../../../apps/pwa/src/components/terminal/ghostty/terminal';
import { osc52 } from '../../../els/pane-selection.js';
import type { SimWorldScenario } from '../types.js';

const MOUSE_ON = '\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[?1002h', MENU = ['┌────────┐', '│ Split  │', '└────────┘'];
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms)); // wait-reason: the terminal draws in the next frame

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-COPY-BY-HAND',
  title: 'Text marked in a terminal is in the clipboard',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><div id="one"></div><div id="two"></div>', { pretendToBeVisual: true }), doc = dom.window.document;
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null });
    dom.window.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200 }) as DOMRect; // 40 × 10 cells of 10 × 20
    let clipboard = 'OLD', platform = 'MacIntel', refuse = false, reads = 0;
    Object.defineProperty(dom.window.navigator, 'clipboard', { value: { writeText: async (text: string) => { if (refuse) throw new Error('refused'); clipboard = text; }, readText: async () => { reads += 1; return clipboard; }, read: async () => { reads += 1; return []; } } });
    Object.defineProperty(dom.window.navigator, 'platform', { get: () => platform });
    const globals = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
    Object.assign(globalThis, { requestAnimationFrame: undefined, cancelAnimationFrame: undefined });
    const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url)), terminals: GhosttyTerminal[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.terminal-copy.check', { name, expected, actual });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const make = async (id: string) => {
      const term = new GhosttyTerminal({ runtime: Promise.resolve(GhosttyRuntime.fromBytes(wasm)), cols: 40, rows: 10 });
      terminals.push(term); term.open(doc.getElementById(id)!); await term.whenReady();
      const seen = { sent: '', menu: [] as unknown[], lines: 0 };
      term.onData((data) => { seen.sent += data; }); term.onMenu((at) => { seen.menu.push(at && 'ours'); }); term.onCopied(() => { seen.lines += 1; });
      const mouse = (type: string, [col, row]: readonly [number, number], extra: MouseEventInit = {}, on: EventTarget = term.screenElement!) =>
        on.dispatchEvent(new dom.window.MouseEvent(type, { clientX: col * 10 + 5, clientY: row * 20 + 5, bubbles: true, cancelable: true, ...extra }));
      const drag = async (from: readonly [number, number], to: readonly [number, number], extra: MouseEventInit = {}, end: EventTarget = term.screenElement!) => {
        seen.sent = ''; mouse('mousedown', from, extra); mouse('mousemove', to, extra, end); await wait(40); mouse('mouseup', to, extra, end); await wait(40);
      };
      const key = async (extra: KeyboardEventInit) => { seen.sent = ''; term.textarea!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'c', code: 'KeyC', bubbles: true, cancelable: true, ...extra })); await wait(5); };
      const right = async (extra: MouseEventInit = {}) => { seen.menu.length = 0; mouse('mousedown', [5, 5], { button: 2, ...extra }); mouse('mouseup', [5, 5], { button: 2, ...extra }); mouse('contextmenu', [5, 5], { button: 2, ...extra }); };
      const program = async (bytes: string) => { term.write(bytes); await wait(40); };
      return { term, seen, mouse, drag, key, right, program };
    };
    try {
      const one = await make('one');
      ctx.recorder.step('a-shell');
      await one.program('hello world\r\n가나다 두 번째\r\n');
      await one.drag([0, 0], [4, 0]); check('a drag copies', clipboard, 'hello');
      await one.program('\x1b[9;1Hspinner'); check('output elsewhere leaves it marked', one.term.getSelection(), 'hello');
      clipboard = 'OLD'; await one.key({ metaKey: true }); check('⌘C', [clipboard, one.seen.sent], ['hello', '']);
      clipboard = 'OLD'; await one.key({ metaKey: true, key: 'ㅊ' }); check('⌘C with the Korean keyboard on', clipboard, 'hello');
      await one.drag([6, 0], [1, 1]); check('two lines, half a wide letter is the whole letter', clipboard, 'world\n가');
      await one.drag([3, 1], [4, 1]); check('from the second half of a letter', clipboard, '나다');
      await one.drag([0, 0], [39, 0], {}, doc.body); check('a drag that ends outside the terminal', clipboard, 'hello world');
      one.term.selectScreen(); await wait(5); check('the whole screen', clipboard.startsWith('hello world\n가나다 두 번째\n'), true);
      await one.program('\x1b[1;1HHELLO'); check('other text there: nothing marked', one.term.getSelection(), '');

      ctx.recorder.step('a-double-click');
      const twice = async (at: readonly [number, number], extra: MouseEventInit = {}) => { for (const detail of [1, 2]) { one.mouse('mousedown', at, { detail, ...extra }); one.mouse('mouseup', at, { detail, ...extra }); } await wait(40); };
      await one.program('\x1b[2J\x1b[1;1H(~/src/a-b_1.ts:12) 가나다 x "v0.4"');
      const picked: string[] = [];
      for (const at of [4, 17, 21, 27, 31, 19] as const) { clipboard = '-'; await twice([at, 0]); picked.push(clipboard); }
      check('a path, a number, Korean from either half, one letter, a version, a sign', picked, ['~/src/a-b_1.ts', '12', '가나다', 'x', 'v0.4', '-']);
      clipboard = '-'; one.mouse('mousedown', [27, 0], { detail: 1 }); one.mouse('mouseup', [27, 0], { detail: 1 }); await wait(5); check('one click copies nothing', clipboard, '-');

      ctx.recorder.step('a-program-with-the-mouse');
      await one.program(`${MOUSE_ON}\x1b[2J\x1b[1;1Hinside els`);
      clipboard = 'OLD'; await one.drag([0, 0], [5, 0]);
      check('the program gets the drag', one.seen.sent, '\x1b[<0;1;1M\x1b[<32;6;1M\x1b[<0;6;1m');
      const lines = one.seen.lines; await one.program(osc52('프로그램이 고른 글'));
      check('its copy arrives, with the small line', [clipboard, one.seen.lines], ['프로그램이 고른 글', lines + 1]);
      await one.key({ metaKey: true }); check('⌘C after it: the text stays, no ^C', [clipboard, one.seen.sent], ['프로그램이 고른 글', '']);
      const els = '\x1b[2J\x1b[1;1Hpane │ 한글 words\x1b[2;1H     │ next words';
      await one.program(els); await one.drag([7, 0], [11, 1]); await one.program(osc52('한글 words\nnext') + els);
      check('els takes its mark away: ours stays on both lines', one.term.seenCopy, '한글 words\nnext');
      await one.program('\x1b[9;1Hspinner'); await one.key({ key: 'Meta', code: 'MetaLeft', metaKey: true }); await one.key({ metaKey: true }); check('output elsewhere and ⌘C leave it', [one.term.seenCopy, clipboard], ['한글 words\nnext', '한글 words\nnext']);
      await one.program('\x1b[2;8HNEXT'); check('other text there: gone', one.term.seenCopy, '');
      await one.program(els); await one.drag([7, 0], [11, 0]); await one.program(osc52('한글')); check('one line', one.term.seenCopy, '한글');
      await one.key({ key: 'a', code: 'KeyA' }); check('a key takes it away', one.term.seenCopy, '');
      await one.drag([7, 0], [11, 0]); await one.program(osc52('something else')); check('text that is not there is not marked', one.term.seenCopy, '');
      await one.program('\x1b[2J\x1b[1;1Hinside els');

      const huge = '가'.repeat(400_000), bytes = osc52(huge);
      for (let at = 0; at < bytes.length; at += 65_536) one.term.write(bytes.slice(at, at + 65_536));
      await wait(20); check('a huge text in pieces', clipboard === huge, true);
      await one.drag([0, 0], [5, 0], { shiftKey: true }); check('Shift + drag is ours', [clipboard, one.seen.sent], ['inside', '']);
      refuse = true; await one.program(osc52('refused once')); refuse = false; await one.key({ metaKey: true });
      check('a refused copy comes with ⌘C', clipboard, 'inside'); // text is marked: that goes first
      await one.drag([0, 0], [5, 0]); refuse = true; await one.program(osc52('refused once')); refuse = false; await one.key({ metaKey: true });
      check('a refused copy comes with ⌘C when nothing is marked', clipboard, 'refused once');

      await one.program('\x1b[2J\x1b[1;1Hinside els'); clipboard = 'OLD'; one.seen.sent = ''; await twice([8, 0]);
      check('a double click goes to the program first', [clipboard, one.seen.sent.split('\x1b').length - 1], ['OLD', 4]);
      await wait(400); check('it copied nothing: the word is marked here', [clipboard, one.term.getSelection()], ['els', 'els']);
      await twice([8, 0]); await one.program(osc52('its own word')); await wait(400); check('it copied the word itself', clipboard, 'its own word');
      await twice([8, 0]); await one.program('\x1b[2Jopened'); await wait(400); check('the double click opened something: nothing copied', clipboard, 'its own word');

      ctx.recorder.step('the-right-click');
      await one.right(); await one.program(MENU.map((row, at) => `\x1b[${6 + at};6H${row}`).join('')); await wait(700);
      check('els draws its menu: ours does not come', one.seen.menu.filter(Boolean), []);
      await one.program('\x1b[2J'); await one.right(); await wait(700); check('the program draws none: ours', one.seen.menu, ['ours']);
      await one.program(MENU.map((row, at) => `\x1b[${6 + at};6H${row}`).join('')); check('its menu comes late: ours goes', one.seen.menu, ['ours', null]);
      await one.program('\x1b[2J'); await one.right({ shiftKey: true }); check('Shift + right-click: ours at once', one.seen.menu, ['ours']);

      ctx.recorder.step('a-finger');
      let scrolled = 0; doc.getElementById('one')!.addEventListener('touchmove', () => { scrolled += 1; });
      const touch = (type: string, ...at: ReadonlyArray<readonly [number, number]>): boolean => {
        const points = at.map(([col, row]) => ({ clientX: col * 10 + 5, clientY: row * 20 + 5 })), event = new dom.window.Event(type, { bubbles: true, cancelable: true });
        Object.assign(event, { touches: type === 'touchend' ? [] : points, changedTouches: points }); return one.term.screenElement!.dispatchEvent(event);
      };
      await one.program('\x1b[2J\x1b[1;1Hfirst 한글 words\x1b[2;1Hnext line'); clipboard = 'OLD'; one.seen.menu.length = 0; one.seen.sent = '';
      touch('touchstart', [7, 0]); await wait(500); check('a finger that stays marks the word', [one.term.getSelection(), clipboard], ['한글', 'OLD']);
      one.mouse('contextmenu', [7, 0]); check('the menu of Android waits', one.seen.menu, []);
      check('nothing else happens at its end', touch('touchend', [7, 0]), false); check('it is copied, and the menu comes', [clipboard, one.seen.menu, one.seen.sent], ['한글', ['ours'], '']);
      touch('touchstart', [7, 0]); await wait(500); touch('touchmove', [3, 1]); await wait(40); touch('touchend', [3, 1]); check('moving on marks more', [clipboard, scrolled], ['한글 words\nnext', 0]);
      touch('touchstart', [7, 0]); await wait(500); touch('touchmove', [2, 0]); await wait(40); touch('touchend', [2, 0]); check('and back: the first word stays in', clipboard, 'rst 한글');
      clipboard = 'OLD'; touch('touchstart', [7, 0]); touch('touchmove', [7, 2]); await wait(500); check('a finger that moves at once scrolls', [touch('touchend', [7, 2]), clipboard, scrolled], [true, 'OLD', 1]);
      touch('touchstart', [7, 0]); touch('touchstart', [7, 0], [12, 0]); await wait(500); touch('touchend', [7, 0]); check('two fingers mark nothing', clipboard, 'OLD');
      one.seen.menu.length = 0; touch('touchstart', [30, 5]); await wait(500); touch('touchend', [30, 5]); check('on an empty place: only the menu, to paste', [clipboard, one.seen.menu, one.term.getSelection()], ['OLD', ['ours'], '']);

      ctx.recorder.step('what-a-program-may-not');
      const two = await make('two'); two.mouse('mousedown', [0, 0]); two.mouse('mouseup', [0, 0]);
      clipboard = 'OLD'; await one.program(osc52('from behind')); check('a terminal that is not in front', clipboard, 'OLD');
      await two.program('\x1b]52;c;?\x07'); check('asking for the clipboard', [two.seen.sent, reads], ['', 0]);
      const now = performance.now; performance.now = () => now.call(performance) + 6_000;
      try { await two.program(osc52('long after')); } finally { performance.now = now; }
      check('long after the last key', clipboard, 'OLD');
      two.term.reset(osc52('replayed')); await wait(10); check('a screen that is shown again', clipboard, 'OLD');

      ctx.recorder.step('windows');
      two.term.dispose(); platform = 'Win32'; doc.getElementById('two')!.replaceChildren();
      const win = await make('two'); await win.program('windows text'); await win.drag([0, 0], [6, 0]);
      clipboard = 'OLD'; await win.key({ ctrlKey: true, shiftKey: true, key: 'C' }); check('Ctrl+Shift+C', [clipboard, win.seen.sent], ['windows', '']);
      clipboard = 'OLD'; await win.key({ ctrlKey: true }); check('Ctrl+C with text marked copies it', [clipboard, win.seen.sent, win.term.getSelection()], ['windows', '', '']);
      clipboard = 'OLD'; await win.key({ ctrlKey: true }); check('with nothing marked it is ^C', [clipboard, win.seen.sent], ['OLD', '\x03']);
      await win.drag([0, 0], [6, 0]); await win.key({ ctrlKey: true, key: 'ㅊ' }); check('with the Korean keyboard on', [clipboard, win.seen.sent], ['windows', '']);
      // The browser pastes only when the key is left to it.
      const left = (term: GhosttyTerminal, extra: KeyboardEventInit): boolean => term.textarea!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'v', code: 'KeyV', bubbles: true, cancelable: true, ...extra }));
      win.seen.sent = ''; check('Ctrl+V, Ctrl+Shift+V and the Korean «ㅍ» are left to the browser', [left(win.term, { ctrlKey: true }), left(win.term, { ctrlKey: true, shiftKey: true, key: 'V' }), left(win.term, { ctrlKey: true, key: 'ㅍ' }), win.seen.sent], [true, true, true, '']);
      check('Ctrl+Q is not', [left(win.term, { ctrlKey: true, key: 'q', code: 'KeyQ' }), win.seen.sent], [false, '\x11']);
      win.term.dispose(); platform = 'MacIntel'; doc.getElementById('two')!.replaceChildren();
      const mac = await make('two'); check('on a Mac Ctrl+V stays ^V', [left(mac.term, { ctrlKey: true }), mac.seen.sent], [false, '\x16']);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'copy-by-hand', diff: String(error) };
    } finally {
      for (const term of terminals) term.dispose();
      Object.assign(globalThis, globals); dom.window.close();
    }
  },
}];
