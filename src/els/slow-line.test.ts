// ELS-SLOW-LINE-LATEST-FRAME: literal expectations (rule 11). The line itself is simulated; the writer and pacer are the real ones.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { createAppFrameWriter } from './attach-view.js';
import { createSlowLine, lineText, loadSlowLinePolicy, openSlowLine, publishLine, readLines } from './slow-line.js';
import { simWorldScenarios, slowLineFixture, typeOverLine } from '../ux-sim/sim-world/els/slow-line-latest-frame.js';

const ESC = '\u001b';
const frame = (rows: string[], cursorRow = rows.length): string => `${ESC}[?25l${ESC}[H${rows.join('\r\n')}${ESC}[${cursorRow};1H${ESC}[?25h`;
function rig() {
  let clock = 0; const out: string[] = [], timers: { at: number; run: () => void }[] = [], events: string[] = [];
  const line = createSlowLine({ policy: loadSlowLinePolicy(), now: () => clock, onChange: (event) => events.push(event),
    setTimer: (run, ms) => { const one = { at: clock + ms, run }; timers.push(one); return () => { const i = timers.indexOf(one); if (i >= 0) timers.splice(i, 1); }; } });
  const paint = createAppFrameWriter((text) => { out.push(text); }, line);
  const pass = (ms: number): void => { clock += ms; for (const one of [...timers]) if (one.at <= clock) { timers.splice(timers.indexOf(one), 1); one.run(); } };
  return { line, paint, out, pass, events };
}

test('the scene: typed characters appear within a second on the slow line, and only with the pacer', async () => {
  expect(await simWorldScenarios[0]!.run({} as never)).toEqual({ ok: true });
});

test('frames that arrive while the terminal is still drawing collapse into one write of the newest', () => {
  const { line, paint, out, pass } = rig();
  paint(frame(['aaaa', 'one ']));
  expect(out[0]!.endsWith(`${ESC}[?2026l${ESC}[5n`)).toBe(true);     // the question follows the synchronized update
  paint(frame(['aaaa', 'two '])); paint(frame(['aaaa', 'thre'])); paint(frame(['bbbb', 'four']));
  expect(out).toHaveLength(1);
  pass(20); expect(line.keys(`${ESC}[0n`, () => {})).toBe('');
  expect(out).toHaveLength(2);
  expect(out[1]).toContain('four'); expect(out[1]).toContain('bbbb'); expect(out[1]).not.toContain('two');
});

test('answers are taken out of the key stream; every other byte arrives, also when an answer is split', () => {
  const { line, paint, pass } = rig();
  paint(frame(['a', 'b']));
  const late: string[] = [];
  expect(line.keys(`x${ESC}[0`, (text) => late.push(text))).toBe('x');
  expect(line.keys(`ny${ESC}[A`, (text) => late.push(text))).toBe(`y${ESC}[A`);
  expect(late).toEqual([]);
  expect(line.keys(`${ESC}[0m`, () => {})).toBe(`${ESC}[0m`);
  paint(frame(['a', 'c'])); expect(line.keys(ESC, (text) => late.push(text))).toBe('');
  expect(late).toEqual([]);                                          // an answer is due: it may be the start of it
  expect(line.keys(`${ESC}[0n`, (text) => late.push(text))).toBe(''); expect(late).toEqual([ESC]);
});

test('an answer split anywhere, however long the rest takes, is never typed', () => {
  for (let cut = 1; cut < 4; cut++) for (const wait of [1, 99, 101, 900, 9_000]) {
    const { line, paint, pass } = rig(), got: string[] = [], late = (text: string): void => { got.push(text); };
    paint(frame(['a', 'b'])); line.keys(`${ESC}[0n`, late); paint(frame(['a', 'c'])); paint(frame(['a', 'd']));
    got.push(line.keys(`k${ESC}[0n`.slice(0, 1 + cut), late)); pass(wait); got.push(line.keys(`${ESC}[0n`.slice(cut), late));
    // Cut right after its first byte, the start of an answer cannot be told from an Esc: past the limit that Esc goes out, the rest never.
    expect([cut, wait, got.join('')]).toEqual([cut, wait, cut === 1 && wait > 100 ? `k${ESC}` : 'k']);
    expect(line.keys('z', late)).toBe('z');
    expect(line.stats().waitingBytes).toBeGreaterThan(0);              // it counted as the answer: the next frame went out
  }
});

test('Esc reaches the app within 100 ms while an answer is due for seconds, and what is typed after it arrives as sent', () => {
  const { line, paint, pass } = rig(), got: string[] = [], late = (text: string): void => { got.push(text); };
  const type = (text: string): void => { const now = line.keys(text, late); if (now) got.push(now); };
  paint(frame(['a', 'b'])); type(`${ESC}[0n`); paint(frame(['a', 'c']));   // from here on no answer comes
  type(ESC); pass(99); expect(got).toEqual([]); pass(1); expect(got.splice(0)).toEqual([ESC]);
  type(ESC); pass(100); type(ESC); pass(100); expect(got.splice(0)).toEqual([ESC, ESC]);
  for (const key of ['[', '0', 'n']) { type(key); pass(100); }          // typed by hand after an Esc: nothing is eaten
  expect(got.splice(0).join('')).toBe('[0n');
  type(ESC); type('x'); expect(got.splice(0)).toEqual([ESC, 'x']);     // Esc, then x: not Alt+x
  type(ESC); type('[A'); expect(got.splice(0)).toEqual([`${ESC}[A`]);
  type(ESC); type(`${ESC}[0n`); expect(got.splice(0)).toEqual([ESC]);
  expect(loadSlowLinePolicy({ ...parse(readFileSync(join(policiesDir(), 'els-slow-line.yaml'), 'utf8')), esc_ms: 60_000 }).esc_ms).toBe(250); // no value can hold Esc longer
});

/** The pane right of the side list, the cursor behind the typed text. */
const prompt = (text: string, over: { side?: string; other?: string; back?: number } = {}): string =>
  `${ESC}[?25l${ESC}[H${[`side│${(over.other ?? 'log').padEnd(20)}`, `${over.side ?? 'list'}│${`> ${text}`.padEnd(20)}`].join('\r\n')}${ESC}[2;${8 + Bun.stringWidth(text) - (over.back ?? 0)}H${ESC}[?25h`;

test('key to screen is measured only when the character fills the cell the cursor stood on', () => {
  const { line, paint, pass } = rig(), answer = (): void => { pass(50); line.keys(`${ESC}[0n`, () => {}); };
  paint(prompt('ab')); answer(); pass(3_000);
  line.keys('a', () => {}); pass(100); line.keys('한', () => {}); pass(100);
  paint(prompt('ab', { other: 'a 한 a 한', side: 'aaaa' })); answer();     // the same characters elsewhere, also on this row left of the pane
  expect(line.stats()).toMatchObject({ keyToScreenMs: null, unseenKeys: 0 });
  paint(prompt('aba')); answer();
  expect(line.stats().keyToScreenMs).toEqual({ p50: 300, p90: 300, max: 300, n: 1 });
  paint(prompt('aba한')); answer();
  expect(line.stats()).toMatchObject({ keyToScreenMs: { p50: 300, max: 300, n: 2 }, unseenKeys: 0 });
});

test('an echo replaced before it was sent is not measured on the write that follows', () => {
  for (const [last, measured] of [['abc', null], ['aba', 1]] as const) {
    const { line, paint, out, pass } = rig();
    paint(`${ESC}[?25l`); paint(prompt('ab')); pass(1_000); pass(3_000);  // a terminal that has not answered yet: writes wait
    line.keys(`${ESC}[0n${ESC}[0n`, () => {}); pass(3_000);
    paint(prompt('ab', { other: 'first' })); paint(prompt('ab', { other: 'x'.repeat(20) }));
    const sent = out.length;
    line.keys('a', () => {}); pass(1_000);                            // typing is over: nothing passes the unanswered write
    paint(prompt('aba')); expect(out).toHaveLength(sent);
    paint(prompt(last)); expect(out).toHaveLength(sent);
    line.keys(`${ESC}[0n`, () => {}); pass(50); line.keys(`${ESC}[0n`, () => {});
    expect(out.length).toBeGreaterThan(sent);
    expect([last, line.stats().keyToScreenMs?.n ?? null, line.stats().unseenKeys]).toEqual([last, measured, measured ? 0 : 1]);
  }
});

test('whatever cannot be confirmed as the echo is called not measured, never a number', () => {
  const cases: [string, (paint: (text: string) => void, key: (text: string) => void, pass: (ms: number) => void) => void][] = [
    ['the program writes more than was typed', (paint, key) => { key('a'); paint(prompt('ab a and more')); }],
    ['the same character lands on the row, the cursor elsewhere', (paint, key) => { key('a'); paint(prompt('aba', { back: 1 })); }],
    ['another character comes', (paint, key) => { key('a'); paint(prompt('abc')); }],
    ['the text before the cursor changes too', (paint, key) => { key('a'); paint(prompt('xba')); }],
    ['the row was streaming by itself just before', (paint, key, pass) => { paint(prompt('aba')); pass(500); key('a'); paint(prompt('abaa')); }],
    ['Enter in between', (paint, key) => { key('a'); key('\r'); paint(prompt('aba')); }],
    ['the cursor is hidden', (paint, key) => { paint(prompt('ab').replace(/\u001b\[2;\d+H\u001b\[\?25h$/, `${ESC}[?25l`)); key('a'); paint(prompt('aba').replace(/\u001b\[2;\d+H\u001b\[\?25h$/, `${ESC}[?25l`)); }],
    ['a password', (paint, key, pass) => { key('a'); pass(15_001); paint(prompt('ab', { other: 'next' })); }],
  ];
  for (const [name, run] of cases) {
    const { line, paint, pass } = rig();
    const settle = (): void => { for (let i = 0; i < 4; i++) { pass(50); line.keys(`${ESC}[0n`, () => {}); } };
    paint(prompt('ab')); settle(); pass(3_000);
    run((text) => { paint(text); settle(); }, (text) => { line.keys(text, () => {}); }, pass);
    expect([name, line.stats().keyToScreenMs, line.stats().unseenKeys]).toEqual([name, null, 1]);
  }
});

test('a terminal that never answers is painted as before; one that stops answering is given up on', () => {
  const mute = rig();
  mute.paint(frame(['a', '1'])); mute.paint(frame(['a', '2']));
  expect(mute.out).toHaveLength(1);
  mute.pass(1_000); expect(mute.out).toHaveLength(2);                 // policy first_answer_ms
  mute.paint(frame(['a', '3'])); mute.paint(frame(['a', '4']));
  expect(mute.out).toHaveLength(4);
  expect(mute.out.slice(1).join('')).not.toContain(`${ESC}[5n`);      // asked once, not on every frame
  const lost = rig();
  lost.paint(frame(['a', '1'])); lost.line.keys(`${ESC}[0n`, () => {});
  lost.paint(frame(['a', '2'])); lost.paint(frame(['a', '3']));
  expect(lost.out).toHaveLength(2);
  lost.pass(15_000); expect(lost.out).toHaveLength(3); expect(lost.events).toEqual(['answer-lost']);
});

test('the row being typed in passes a write the terminal has not confirmed', () => {
  const { line, paint, out, pass } = rig();
  paint(frame(['body', '>   '])); line.keys(`${ESC}[0n`, () => {});
  paint(frame(['bod2', '>   ']));
  pass(50); expect(line.keys('x', () => {})).toBe('x');
  paint(frame(['bod3', '> x ']));
  expect(out).toHaveLength(3); expect(out[2]).toContain('> x'); expect(out[2]).not.toContain('bod3');
  line.keys(`${ESC}[0n${ESC}[0n`, () => {});
  expect(out.at(-1)).toContain('bod3');                               // the rest is still owed and follows
});

test('on a line too slow for everything, a small change is late but never forgotten', () => {
  const { line, paint, out, pass } = rig();
  const wide = (text: string): string => text.repeat(200).slice(0, 200);
  let drew = -1;
  for (let i = 0; i < 40 && drew < 0; i++) {
    paint(`${ESC}[?25l${ESC}[H${[...Array.from({ length: 30 }, (_, row) => wide(`${i * 31 + row} `)), i < 10 ? wide('.') : `x${wide('.').slice(1)}`, wide('-')].join('\r\n')}${ESC}[?25l`);
    pass(700); line.keys(`${ESC}[0n`, () => {});
    if (out.some((text) => /\u001b\[31;1Hx/.test(text))) drew = i;
  }
  expect(drew).toBeGreaterThan(9); expect(drew).toBeLessThan(26);
});

test('a terminal without an answer still ends on the right screen, and the fast line keeps whole frames', () => {
  const f = { ...slowLineFixture, bytes_per_second: 5_000_000, one_way_ms: 2, loss: 0 };
  const fast = typeOverLine(f, { paced: true });
  expect(fast.matches).toBe(true); expect(fast.max).toBeLessThan(50); expect(fast.stats).toMatchObject({ slow: false, writeBytes: null });
  expect(typeOverLine(f, { paced: true, answers: false }).matches).toBe(true);
});

test('els line reads what each attached screen measured and forgets screens that are gone', () => {
  const root = mkdtempSync(join(tmpdir(), 'els-line-'));
  try {
    expect(lineText(readLines(root))).toBe('No els screen is attached.');
    const { line, paint, pass } = rig();
    paint(prompt('')); pass(180); line.keys(`${ESC}[0n`, () => {}); pass(3_000); line.keys('c', () => {}); paint(prompt('c')); pass(200); line.keys(`${ESC}[0n`, () => {});
    const stop = publishLine(root, line, 'els over ssh', () => {});
    expect(lineText(readLines(root))).toMatch(/^els over ssh \(pid \d+\): fast line · waiting 0 bytes, 0 ms · answer 200 ms \(p90 200\) · key to screen 200 ms \(p90 200, max 200, 1 characters\)$/);
    writeFileSync(join(root, 'els', 'line', '999999999.json'), '{}');
    expect(readLines(root)).toHaveLength(1);
    stop(); expect(readLines(root)).toEqual([]);
    const failed: unknown[] = [], end = publishLine(root, line, 'els here', (error) => failed.push(error));
    const file = join(root, 'els', 'line', `${process.pid}.json`);
    rmSync(file); mkdirSync(file);                                    // the file cannot be removed any more
    expect(end).not.toThrow(); expect(failed).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a policy value outside its limit is clamped, a broken one refused', () => {
  const raw = { version: 1, enabled: true, limits: {} as Record<string, number> } as Record<string, unknown>;
  for (const key of ['first_answer_ms', 'lost_answer_ms', 'write_target_ms', 'min_write_bytes', 'fast_write_bytes', 'quiet_refresh_ms', 'typing_ms', 'echo_ms', 'esc_ms', 'publish_ms']) { raw[key] = 500; (raw.limits as Record<string, number>)[key] = 100; }
  expect(loadSlowLinePolicy(raw)).toMatchObject({ enabled: true, quiet_refresh_ms: 100 });
  expect(() => loadSlowLinePolicy({ ...raw, quiet_refresh_ms: 'soon' })).toThrow('quiet_refresh_ms');
  const logged: string[] = [];                                        // els still opens, unpaced
  expect(openSlowLine((event) => logged.push(event), () => { throw new Error('missing'); })).toBeUndefined();
  expect(logged).toEqual(['line-policy-invalid']);
});

test('whatever is skipped, once the line is idle the terminal holds exactly the last screen (random frames, sizes, keys, answers)', () => {
  for (let seed = 1; seed <= 200; seed++) {
    let state = seed; const next = (n: number): number => { state = (state * 48271) % 2147483647; return state % n; };
    const { line, paint, out, pass } = rig();
    let height = 6, rows = Array.from({ length: height }, () => ' '.repeat(40)), drawn = 0;
    const screen: string[] = [];
    const drain = (): void => { for (; drawn < out.length; drawn++) {
      const text = out[drawn]!;
      if (text.includes(`${ESC}[H`)) text.slice(text.indexOf(`${ESC}[H`) + 3).split('\r\n').forEach((row, i) => { screen[i] = row; });
      else for (const part of text.split(/(?=\u001b\[\d+;1H)/)) { const m = /^\u001b\[(\d+);1H([\s\S]*)$/.exec(part); if (m && Bun.stripANSI(m[2]!)) screen[Number(m[1]) - 1] = m[2]!; }
    } };
    for (let step = 0; step < 120; step++) {
      const what = next(10);
      if (what === 0) { height = 4 + next(5); rows = Array.from({ length: height }, () => String(next(1000)).padEnd(40)); }
      else if (what < 7) rows = rows.map((row) => next(3) ? row : `${String.fromCharCode(97 + next(26)).repeat(next(200) + 1)}`.slice(0, 40).padEnd(40));
      else if (what === 7) line.keys('k', () => {});
      else { pass(next(400)); drain(); line.keys(`${ESC}[0n`, () => {}); }
      paint(next(2) ? `${ESC}[?25l${ESC}[H${rows.join('\r\n')}${ESC}[?25l` : frame(rows, 1 + next(height)));
    }
    for (let i = 0; i < 80; i++) { pass(500); drain(); line.keys(`${ESC}[0n`, () => {}); }
    drain();
    expect(screen.slice(0, height).map((row) => Bun.stripANSI(row).trimEnd())).toEqual(rows.map((row) => row.trimEnd()));
  }
});
