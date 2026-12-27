import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { GhosttyRuntime } from '../../../../apps/pwa/src/components/terminal/ghostty/core';
import { GhosttyTerminal } from '../../../../apps/pwa/src/components/terminal/ghostty/terminal';
import type { SimWorldScenario } from '../types.js';

// Browser events are replayed on the real terminal textarea. The shell model applies DEL to
// Unicode characters, as a readline-style shell does, rather than simply concatenating bytes.
const words = [
  { word: '한글', steps: [['ㅎ', '하', '한'], ['ㄱ', '그', '글']] },
  { word: '감사합니다', steps: [['ㄱ', '가', '감'], ['ㅅ', '사'], ['ㅎ', '하', '합'], ['ㄴ', '니'], ['ㄷ', '다']] },
  { word: '와와와와와', steps: Array.from({ length: 5 }, () => ['ㅇ', '오', '와']) },
  { word: '빠르게', steps: [['ㅃ', '빠'], ['ㄹ', '르'], ['ㄱ', '게']] },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANGUL-TYPED-IN-THE-TERMINAL-ARRIVES-WHOLE',
  title: 'Korean typed in the terminal arrives whole',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><div id="one"></div><div id="two"></div><input id="side">', { pretendToBeVisual: true });
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null });
    const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));
    const terminals: GhosttyTerminal[] = [];
    let shell = '', raw = '';
    const check = (name: string, expected: string, actual = shell) => {
      ctx.recorder.event('desktop.hangul.check', { name, expected, actual });
      if (actual !== expected) throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    try {
      const make = async (id: string) => {
        const term = new GhosttyTerminal({ runtime: Promise.resolve(GhosttyRuntime.fromBytes(wasm)) });
        terminals.push(term);
        term.open(dom.window.document.getElementById(id)!);
        await term.whenReady();
        term.onData(data => { raw += data; for (const ch of data) shell = ch === '\x7f' ? [...shell].slice(0, -1).join('') : shell + ch; });
        return term;
      };
      const first = await make('one');
      const second = await make('two');
      let term = first;
      const field = () => term.textarea!;
      const key = (key: string, keyCode: number, extra: KeyboardEventInit = {}) => {
        const event = new dom.window.KeyboardEvent('keydown', { key, code: key === 'ㅎ' ? 'KeyG' : key, keyCode, bubbles: true, cancelable: true, ...extra });
        field().dispatchEvent(event); return event.defaultPrevented;
      };
      const input = (value: string, inputType = 'insertText', composing = false) => {
        field().value = value;
        field().dispatchEvent(new dom.window.InputEvent('input', { inputType, isComposing: composing, bubbles: true }));
      };
      const composition = (kind: 'compositionstart' | 'compositionupdate' | 'compositionend', data = '') =>
        field().dispatchEvent(new dom.window.CompositionEvent(kind, { data, bubbles: true }));
      const clear = () => { field().dispatchEvent(new dom.window.Event('blur')); shell = ''; raw = ''; };
      const type = (entry: typeof words[number], plain: boolean) => {
        let prefix = field().value;
        for (const [index, updates] of entry.steps.entries()) {
          if (plain && index === 0) {
            if (key(updates[0]!, 71)) throw new Error('plain Hangul key default prevented');
            input(prefix + updates[0]);
          }
          composition('compositionstart');
          for (const text of updates.slice(plain && index === 0 ? 1 : 0)) {
            key('Process', 229);
            composition('compositionupdate', text);
            input(prefix + text, 'insertCompositionText', true);
          }
          const last = updates[updates.length - 1]!;
          composition('compositionend', last);
          input(prefix + last, 'insertText');
          prefix += last;
        }
      };
      for (const entry of words) {
        for (const plain of [true, false]) {
          clear(); type(entry, plain); check(`${plain ? 'plain' : '229'} ${entry.word}`, entry.word);
        }
      }
      for (const entry of words) {
        clear(); input('hello'); type(entry, false); check(`after English ${entry.word}`, `hello${entry.word}`);
        clear(); input(','); type(entry, false); check(`after comma ${entry.word}`, `,${entry.word}`);
        clear(); key('Enter', 13); shell = ''; type(entry, false); check(`after Enter ${entry.word}`, entry.word);
        clear(); term = term === first ? second : first; type(entry, false); check(`after tab switch ${entry.word}`, entry.word);
      }
      // macOS 2-Set can begin a composition on a consonant following a plain
      // letter and then rebuild the previous syllable, not merely append text.
      clear(); input('ㅎ'); input('하'); input('하ㄴ');
      composition('compositionstart'); composition('compositionupdate', '한'); input('한', 'insertCompositionText', true);
      composition('compositionend', '한'); input('한'); input('한ㄱ'); input('한그'); input('한글');
      check('macOS consonant rebuild', '한글');
      // iPad rewrites without composition events.
      clear(); for (const value of ['ㅎ', '하', '한', '한ㄱ', '한그', '한글']) input(value);
      check('iPad replacement input', '한글');
      // Safari compositionend can precede its final input event.
      clear(); composition('compositionstart'); composition('compositionupdate', '한');
      composition('compositionend', '한'); input('한'); check('Safari end then input', '한');
      // Windows Chromium sends composing input before the compositionend, followed
      // by a final input carrying the same field value.
      clear(); key('Process', 229); composition('compositionstart');
      composition('compositionupdate', 'ㅎ'); input('ㅎ', 'insertCompositionText', true);
      composition('compositionupdate', '하'); input('하', 'insertCompositionText', true);
      composition('compositionupdate', '한'); input('한', 'insertCompositionText', true);
      composition('compositionend', '한'); input('한'); check('Windows composition and final input', '한');
      // A program repaint must not disturb the hidden input field.
      clear(); input('ㅎ'); term.write('\x1b[2J\x1b[H'); input('하'); input('한'); check('program repaint', '한');
      clear(); term.focus(); input('한'); (dom.window.document.getElementById('side') as HTMLInputElement).focus();
      term.focus(); input('글'); check('page focus change', '한글');
      clear(); input('a'); check('English', 'a');
      key('c', 67, { ctrlKey: true }); check('Ctrl+C', 'a\x03');
      clear(); composition('compositionstart'); composition('compositionupdate', '한'); input('한', 'insertCompositionText', true);
      key('Backspace', 8); composition('compositionupdate', '하'); input('하', 'insertCompositionText', true);
      composition('compositionend', '하'); input('하'); check('Backspace while composing', '하');
      clear(); input('앞'); composition('compositionstart'); composition('compositionupdate', '한'); input('앞한', 'insertCompositionText', true);
      key('Backspace', 8); composition('compositionupdate', '하'); input('앞하', 'insertCompositionText', true);
      composition('compositionend', '하'); input('앞하'); check('Backspace keeps earlier text', '앞하');
      clear(); composition('compositionstart'); composition('compositionupdate', '한'); input('한', 'insertCompositionText', true);
      key('Enter', 13); composition('compositionend', '한'); check('Enter while composing', '한\r');
      clear(); composition('compositionstart'); composition('compositionupdate', '한'); input('한', 'insertCompositionText', true);
      key('ArrowLeft', 37); composition('compositionend', '한'); check('arrow while composing', '한\x1b[D');
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'terminal input mismatch', diff: String(error) };
    } finally {
      terminals.forEach(t => t.dispose()); dom.window.close();
    }
  },
}];
