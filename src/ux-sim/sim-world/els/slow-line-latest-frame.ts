// ELS-SLOW-LINE-LATEST-FRAME: the real frame writer and pacer on a virtual clock, over a line that carries 10 KB/s.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { createAppFrameWriter } from '../../../els/attach-view.js';
import { createSlowLine, loadSlowLinePolicy, type LineStats } from '../../../els/slow-line.js';
import type { SimWorldScenario } from '../types.js';

export interface SlowLineFixture { cols: number; rows: number; bytes_per_second: number; one_way_ms: number; retransmit_ms: number; loss: number; frame_ms: number; key_ms: number; keys: number; goal_ms: number }
const pack = parse(readFileSync(new URL('../../worlds/packs/els/els-slow-line-latest-frame.yaml', import.meta.url), 'utf8')) as { scenarios: { id: string }[]; fixture: SlowLineFixture };
export const slowLineFixture = pack.fixture;

export interface TypingRun { keyToScreen: number[]; p50: number; max: number; stats?: LineStats; matches: boolean; bytes: number }
/** Type into a busy pane over the line. `paced: false` is the writer without the pacer; `answers: false` a mute terminal. */
export function typeOverLine(f: SlowLineFixture, opts: { paced: boolean; answers?: boolean; cursor?: boolean }): TypingRun {
  let clock = 0, order = 0, seed = 7, freeAt = 0, bytes = 0, lastArrival = 0;
  const events: { at: number; order: number; run: () => void }[] = [];
  const at = (ms: number, run: () => void): (() => void) => { const one = { at: clock + ms, order: order++, run }; events.push(one); return () => { const i = events.indexOf(one); if (i >= 0) events.splice(i, 1); }; };
  // TCP: a lost segment is sent again, and everything behind it waits.
  const lost = (): number => { seed = (seed * 48271) % 2147483647; return seed / 2147483647 < f.loss ? f.retransmit_ms : 0; };
  const line = opts.paced ? createSlowLine({ policy: loadSlowLinePolicy(), now: () => clock, setTimer: (run, ms) => at(ms, run) }) : undefined;
  const screen: string[] = Array.from({ length: f.rows }, () => '');
  const typedRow = f.rows - 2;
  let typed = '', body = 0;
  const waiting: { text: string; at: number }[] = [], keyToScreen: number[] = [];
  const draw = (text: string): void => {
    if (text.includes('\u001b[H')) text.slice(text.indexOf('\u001b[H') + 3).split('\r\n').forEach((row, i) => { screen[i] = row; });
    else for (const part of text.split(/(?=\u001b\[\d+;1H)/)) { const m = /^\u001b\[(\d+);1H([\s\S]*)$/.exec(part); if (m) screen[Number(m[1]) - 1] = m[2]!; }
    while (waiting[0] && Bun.stripANSI(screen[typedRow]!).includes(`> ${waiting[0].text}`)) keyToScreen.push(clock - waiting.shift()!.at);
    if (opts.answers !== false && text.endsWith('\u001b[5n')) at(f.one_way_ms + lost(), () => { line?.keys('\u001b[0n', () => {}); });
  };
  const write = createAppFrameWriter((text) => {
    const size = Buffer.byteLength(text); bytes += size;
    freeAt = Math.max(clock, freeAt) + size / f.bytes_per_second * 1000;
    lastArrival = Math.max(lastArrival, freeAt + f.one_way_ms + lost());
    at(lastArrival - clock, () => draw(text));
  }, line);
  const wide = (text: string): string => text.padEnd(f.cols).slice(0, f.cols);
  let frame: string[] = [];
  const paint = (): void => {
    frame = Array.from({ length: f.rows }, (_, row) => wide(row === typedRow ? `> ${typed} ` : row === typedRow - 1 ? `${'|/-\\'[Math.floor(clock / f.frame_ms) % 4]} Working` : `${body + row} ${'streamed words '.repeat(12)}`));
    write(`\u001b[?25l\u001b[H${frame.join('\r\n')}${opts.cursor === false ? '\u001b[?25l' : `\u001b[${typedRow + 1};${typed.length + 3}H\u001b[?25h`}`);
  };
  const end = 5_000 + f.keys * f.key_ms;
  for (let ms = 0; ms < end; ms += f.frame_ms) at(ms, () => { body++; paint(); });
  for (let i = 0; i < f.keys; i++) at(5_000 + i * f.key_ms, () => at(f.one_way_ms + lost(), () => {
    const key = String.fromCharCode(97 + i % 26);
    typed += line ? line.keys(key, () => {}) : key; paint();
  }) && waiting.push({ text: 'abcdefghijklmnopqrstuvwxyz'.repeat(3).slice(0, i + 1), at: clock }));
  while (events.length && clock < 600_000) { events.sort((a, b) => a.at - b.at || a.order - b.order); const one = events.shift()!; clock = one.at; one.run(); }
  const sorted = [...keyToScreen].sort((a, b) => a - b);
  const matches = frame.every((row, i) => Bun.stripANSI(screen[i]!).trimEnd() === row.trimEnd());
  return { keyToScreen, p50: sorted[Math.floor(sorted.length / 2)] ?? Infinity, max: sorted.at(-1) ?? Infinity, stats: line?.stats(), matches, bytes };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: pack.scenarios[0]!.id,
  title: 'Typing stays under a second on a slow line while a pane streams',
  async run() {
    const f = pack.fixture;
    const before = typeOverLine(f, { paced: false }), after = typeOverLine(f, { paced: true }), hidden = typeOverLine(f, { paced: true, cursor: false });
    const ok = before.p50 > 10 * f.goal_ms && [after, hidden].every((run) => run.keyToScreen.length === f.keys && run.p50 < f.goal_ms && run.max < 3 * f.goal_ms && run.matches);
    return ok ? { ok } : { ok, reason: 'typing-behind-slow-line', diff: JSON.stringify({ before: before.p50, after: [after.p50, after.max, after.matches], hidden: [hidden.p50, hidden.max, hidden.matches] }) };
  },
}];
