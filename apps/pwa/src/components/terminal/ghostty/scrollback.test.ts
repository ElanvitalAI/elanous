import { readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { GhosttyRuntime } from './core';
import { GhosttyTerminal } from './terminal';

const wasm = readFileSync(new URL('../../../../public/libghostty/ghostty-vt.wasm', import.meta.url));

for (const cols of [80, 200]) {
  test(`a terminal that asks for 5,000 lines keeps thousands of ${cols} columns, and no more than it asked for`, async () => {
    const terminal = new GhosttyTerminal({ runtime: Promise.resolve(GhosttyRuntime.fromBytes(wasm)), cols, rows: 40, scrollback: 5000 });
    await terminal.whenReady();
    for (let i = 0; i < 12_000; i += 100) terminal.write(Array.from({ length: 100 }, (_, n) => `${String(i + n).padEnd(cols - 1, 'x')}\r\n`).join(''));
    const kept = terminal.buffer.active.baseY;
    expect(kept).toBeGreaterThan(4_000); // the core drops whole pages: 4,490 at 80 columns, 4,946 at 200
    expect(kept).toBeLessThanOrEqual(5_000);
    terminal.dispose();
  });
}

test('where every word has its own colour the byte bound ends the history sooner', async () => {
  const terminal = new GhosttyTerminal({ runtime: Promise.resolve(GhosttyRuntime.fromBytes(wasm)), cols: 200, rows: 40, scrollback: 5000 });
  await terminal.whenReady();
  const word = (line: number, n: number): string => `\x1b[38;2;${[line * 7 + n * 13, n * 9, line].map((c) => c % 256).join(';')}mword    `;
  for (let i = 0; i < 12_000; i++) terminal.write(`${Array.from({ length: 24 }, (_, n) => word(i, n)).join('')}\x1b[0m\r\n`);
  expect(terminal.buffer.active.baseY).toBeGreaterThan(2_000);
  expect(terminal.buffer.active.baseY).toBeLessThan(4_500); // without the bound 4,946, and half as much memory again
  terminal.dispose();
});
