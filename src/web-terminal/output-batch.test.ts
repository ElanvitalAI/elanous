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
  expect(sent.length <= 200).toBe(true);
});

test('a print that keeps going goes as few wide messages, not one per batch_ms', async () => {
  const sent: string[] = []; const b = batchOutput((d) => sent.push(d));
  let whole = '';
  for (let i = 0; i < 200; i++) {
    const piece = `${i}:`.padEnd(128, 'x'); whole += piece; b.push(piece);
    await wait(1); // 1 ms apart: a print that keeps going for a few hundred ms
  }
  b.flush();
  expect(sent.join('') === whole).toBe(true);
  // TERMINAL-WINDOWS-BIG-OUTPUT: while the print keeps going the window widens (batch_ms doubling, up to max_batch_ms);
  // at the fixed 5 ms cadence this stream was one message per 5 ms (~40 here) and the public Windows app showed 5 MB in 2~4 s.
  expect(sent.length <= 24).toBe(true);
});

test('no message holds much more than flush_kb: a burst faster than that does not wait for the window', () => {
  const sent: string[] = []; const b = batchOutput((d) => sent.push(d));
  const piece = '0'.padEnd(1024, 'y');
  for (let i = 0; i < 600; i++) b.push(piece); // 600 KB at once, before any window fires
  b.flush();
  expect(sent.join('') === piece.repeat(600)).toBe(true);
  expect(sent.length <= 4).toBe(true);
  expect(sent.every((m) => m.length <= 512 * 1024 + 1024)).toBe(true);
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