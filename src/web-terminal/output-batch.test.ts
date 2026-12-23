import { expect, test } from 'bun:test';
import type { PreviewTerminal } from '../preview/terminal.js';
import { batchOutput } from './output-batch.js';
import { registerPreviewTerminalForWebTap, unregisterPreviewTerminalForWebTap } from './preview-tap-registry.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('the first piece after a pause goes at once; the pieces behind it travel together, in order', async () => {
  const sent: string[] = []; const b = batchOutput((d) => sent.push(d));
  b.push('a'); expect(sent).toEqual(['a']);
  b.push('b'); b.push('c'); expect(sent).toEqual(['a']);
  await wait(30); expect(sent).toEqual(['a', 'bc']);
  await wait(30); b.push('d'); expect(sent).toEqual(['a', 'bc', 'd']); // a key typed later is not held back
});

test('5 MB in 15,000 pieces becomes few messages and not a character is lost', async () => {
  const sent: string[] = []; const b = batchOutput((d) => sent.push(d));
  let whole = '';
  for (let i = 0; i < 15_000; i++) {
    const piece = `${i}:`.padEnd(333, i % 2 ? 'x' : '가'); whole += piece; b.push(piece);
    if (i % 50 === 0) await new Promise((r) => setImmediate(r)); // the shell keeps printing while the loop goes on
  }
  b.flush();
  expect(sent.join('') === whole).toBe(true);
  // 출처: 내부 문서 `DESKTOP-TERMINAL-PERFORMANCE` §6 — the budget for 5 MB (15,000 messages before).
  expect(sent.length <= 1_500).toBe(true);
});

test('what is still waiting is sent before the viewer or the shell goes away, and never after it', async () => {
  let tap: (chunk: string) => void = () => {};
  const pt = { isAlive: true, pid: 1, cols: 80, rows: 24, addRawOutputTap: (cb: typeof tap) => { tap = cb; return () => { tap = () => {}; }; } } as unknown as PreviewTerminal;
  const sent: string[] = [];
  const handle = { terminalOutput: async (session: string, _t: string, data: string) => { sent.push(`${session}:${data}`); return true; } };
  const detach = registerPreviewTerminalForWebTap(pt, 's1', 't1', handle);
  tap('a'); tap('b'); tap('last'); detach(); expect(sent).toEqual(['s1:a', 's1:blast']);
  registerPreviewTerminalForWebTap(pt, 's2', 't1', handle);
  tap('c'); tap('bye'); unregisterPreviewTerminalForWebTap(pt); expect(sent.slice(2)).toEqual(['s2:c', 's2:bye']);
  await wait(30); expect(sent).toHaveLength(4);
});
