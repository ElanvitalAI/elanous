// HANGUL-STAYS-IN-PLACE — synthetic browser events through the real Ghostty terminal and renderer.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { GhosttyRuntime } from '../../../../apps/pwa/src/components/terminal/ghostty/core';
import { GhosttyTerminal } from '../../../../apps/pwa/src/components/terminal/ghostty/terminal';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANGUL-STAYS-IN-PLACE',
  title: 'Composing and committed Hangul stay at the cursor in the same frame position',
  async run(ctx) {
    const dom = new JSDOM('<div id="terminal"></div>', { pretendToBeVisual: true });
    let drawn: string[] = [];
    const canvas = {
      font: '', fillStyle: '', textBaseline: 'top',
      measureText: () => ({ width: 8 }), setTransform() {},
      fillRect(x: number, y: number, _w: number, h: number) { if (x === 0 && y === 0 && h > 12) drawn = []; },
      fillText(text: string, x: number, y: number) { if (text.trim()) drawn.push(`${text}@${x},${y}`); },
    };
    Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => canvas });
    const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));
    const terminal = new GhosttyTerminal({ runtime: Promise.resolve(GhosttyRuntime.fromBytes(wasm)), cols: 20, rows: 4, fontSize: 10 });
    const sent: string[] = [];
    terminal.onData(data => sent.push(data));
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.hangul.frame', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    try {
      terminal.open(dom.window.document.getElementById('terminal')!);
      await terminal.whenReady();
      const field = terminal.textarea!;
      const composition = (type: string, data = '') => field.dispatchEvent(new dom.window.CompositionEvent(type, { data, bubbles: true }));
      const compose = (text: string) => {
        composition('compositionupdate', text);
        field.value = text;
        field.dispatchEvent(new dom.window.InputEvent('input', { inputType: 'insertCompositionText', data: text, isComposing: true, bubbles: true }));
      };
      const frame = async () => { await new Promise(resolve => setTimeout(resolve, 50)); return [...drawn]; };
      terminal.write('ls ');
      composition('compositionstart');
      compose('한');
      check('composing position', await frame(), ['l@0,9.5', 's@8,9.5', '한@27.4,9.5']);
      check('no early input', sent, []);
      composition('compositionend', '한');
      check('committed once', sent, ['한']);
      terminal.write('한');
      check('finished position', await frame(), ['l@0,9.5', 's@8,9.5', '한@27.4,9.5']);
      composition('compositionstart');
      compose('ㄱ');
      check('next composing position', await frame(), ['l@0,9.5', 's@8,9.5', '한@27.4,9.5', 'ㄱ@43.4,9.5']);
      terminal.write('\r\n$ ');
      check('cursor moved while composing', await frame(), ['l@0,9.5', 's@8,9.5', '한@27.4,9.5', '$@0,21.5', 'ㄱ@19.4,21.5']);
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'hangul frame mismatch', diff: String(error) };
    } finally {
      terminal.dispose();
      dom.window.close();
    }
  },
}];
