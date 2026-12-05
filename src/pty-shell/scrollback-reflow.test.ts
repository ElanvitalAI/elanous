// ELS-SCROLLBACK-REFLOW (대표 12-05 09:25) — scene tests: the stage plays the OS only (it hands the registry the bytes a
// program wrote); the emulator, the screen render, the scroll anchor and the saved history are the real ones.
// Expectations are literals, never rebuilt from product helpers.
import { afterEach, expect, test } from 'bun:test';
import { resetForTesting, setPtyAdapterForTesting, startPty, type PtyHandle, type StartOpts } from './registry.js';
import { wrapAnsiLine, wrapText } from './scrollback-reflow.js';

const ESC = '\u001b';

function stage() {
  const callbacks: { data?: (chunk: string) => void } = {};
  return {
    emit: (chunk: string): void => callbacks.data?.(chunk),
    adapter: { pid: 4344, write() {}, kill() {}, resize() {}, onData(cb: (chunk: string) => void) { callbacks.data = cb; return { dispose() {} }; }, onExit() { return { dispose() {} }; } },
  };
}

afterEach(() => { resetForTesting(); setPtyAdapterForTesting(null); });

function pane(id: string, cols: number, rows: number): { handle: PtyHandle; emit: (chunk: string) => void } {
  const os = stage();
  setPtyAdapterForTesting(() => os.adapter);
  const handle = startPty({ id, kind: 'shell', cmd: 'reflow-stand-in', detach: true, cols, rows } as StartOpts);
  return { handle, emit: os.emit };
}

/** The screen rows under the render header. */
async function rows(handle: PtyHandle, options?: { ansi?: boolean; anchor?: number; view?: string }): Promise<string[]> {
  return (await handle.renderScreen(options)).split('\n').slice(1);
}

test('a long line written at 40 cols is one row at 120 and wraps again at 40', async () => {
  const { handle, emit } = pane('shell_5c0ef101', 40, 5);
  emit(`${'ABCDEFGHIJ'.repeat(10)}\r\n$`);
  expect(await rows(handle)).toEqual([
    'ABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJ',
    'ABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJ',
    'ABCDEFGHIJABCDEFGHIJ',
    '$',
  ]);
  handle.resize(120, 5);
  expect(await rows(handle)).toEqual([
    'ABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJ',
    '$',
  ]);
  handle.resize(40, 5);
  expect(await rows(handle)).toEqual([
    'ABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJ',
    'ABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJ',
    'ABCDEFGHIJABCDEFGHIJ',
    '$',
  ]);
});

test('a Korean line crossing the boundary never splits a wide character, and rejoins whole when wider', async () => {
  const { handle, emit } = pane('shell_5c0ef102', 21, 6);
  emit(`ab가나다라마바사아자차\r\n$`);
  // 'ab' + 9 syllables = 20 cells; the 10th needs 2 and only 1 is left — it moves down whole.
  expect(await rows(handle)).toEqual(['ab가나다라마바사아자', '차', '$']);
  handle.resize(40, 6);
  expect(await rows(handle)).toEqual(['ab가나다라마바사아자차', '$']);
  handle.resize(7, 6);
  expect(await rows(handle)).toEqual(['ab가나', '다라마', '바사아', '자차', '$']);
  handle.resize(40, 6);
  expect(await rows(handle)).toEqual(['ab가나다라마바사아자차', '$']);
});

test('coloured text keeps its colour on both sides of a wrap and after the re-wrap', async () => {
  const { handle, emit } = pane('shell_5c0ef103', 20, 4);
  emit(`${ESC}[31m${'R'.repeat(30)}${ESC}[0m plain\r\n$`);
  expect(await rows(handle, { ansi: true })).toEqual([
    `${ESC}[31mRRRRRRRRRRRRRRRRRRRR${ESC}[0m`,
    `${ESC}[31mRRRRRRRRRR${ESC}[0m plain`,
    '$',
  ]);
  handle.resize(60, 4);
  expect(await rows(handle, { ansi: true })).toEqual([
    `${ESC}[31mRRRRRRRRRRRRRRRRRRRRRRRRRRRRRR${ESC}[0m plain`,
    '$',
  ]);
});

test('a scrolled-up view stays on the same text through narrow → wide → narrow (the anchor is kept)', async () => {
  const { handle, emit } = pane('shell_5c0ef104', 40, 10);
  // 60 lines of 58 cells: 2 rows each at 40 cols (120 rows + the prompt row).
  emit(Array.from({ length: 60 }, (_, i) => `line ${String(i).padStart(2, '0')} ${'x'.repeat(50)}`).join('\r\n') + '\r\n$');
  // The els attach loop: anchor = history address − lines scrolled; the emulator resolves it in the same render.
  await handle.renderScreen();                      // the emulator has parsed every byte (the attach loop reads after a render)
  const history = handle.historyLines!();
  const anchor = history - 41;                      // the top row = row 70 = the first row of «line 35»
  expect((await rows(handle, { ansi: false, anchor }))[0]).toBe(`line 35 ${'x'.repeat(32)}`);
  handle.resize(120, 10);
  expect((await rows(handle, { anchor }))[0]).toBe(`line 35 ${'x'.repeat(50)}`);
  expect((await rows(handle, { anchor }))[1]).toBe(`line 36 ${'x'.repeat(50)}`);
  handle.resize(40, 10);
  expect((await rows(handle, { anchor }))[0]).toBe(`line 35 ${'x'.repeat(32)}`);
  expect((await rows(handle, { anchor }))[1]).toBe('x'.repeat(18));
});

test('a view whose top row is a wrapped continuation lands on that logical line after widening', async () => {
  const { handle, emit } = pane('shell_5c0ef105', 40, 10);
  emit(Array.from({ length: 60 }, (_, i) => `line ${String(i).padStart(2, '0')} ${'y'.repeat(50)}`).join('\r\n') + '\r\n$');
  await handle.renderScreen();
  const anchor = handle.historyLines!() - 40;       // row 71 = the second row of «line 35»
  expect((await rows(handle, { anchor }))[0]).toBe('y'.repeat(18));
  handle.resize(120, 10);
  expect((await rows(handle, { anchor }))[0]).toBe(`line 35 ${'y'.repeat(50)}`);
});

test('a continuation row comes back as itself through narrow → wide → narrow (the original cell offset is kept)', async () => {
  // Review #42831 must-fix 1: widening folds the continuation into its line start; narrowing again must not snap to that start.
  const { handle, emit } = pane('shell_5c0ef108', 40, 10);
  emit(Array.from({ length: 60 }, (_, i) => `line ${String(i).padStart(2, '0')} ${'y'.repeat(50)}`).join('\r\n') + '\r\n$');
  await handle.renderScreen();
  const anchor = handle.historyLines!() - 40;       // row 71 = the second row of «line 35»
  expect((await rows(handle, { anchor })).slice(0, 2)).toEqual(['y'.repeat(18), `line 36 ${'y'.repeat(32)}`]);
  handle.resize(120, 10);
  expect((await rows(handle, { anchor })).slice(0, 2)).toEqual([`line 35 ${'y'.repeat(50)}`, `line 36 ${'y'.repeat(50)}`]);
  handle.resize(40, 10);
  expect((await rows(handle, { anchor })).slice(0, 2)).toEqual(['y'.repeat(18), `line 36 ${'y'.repeat(32)}`]);
  // Output that arrives while the view sits there moves the cursor, not the view's logical row.
  emit('\r\nmore 1\r\nmore 2\r\n$');
  handle.resize(120, 10);
  expect((await rows(handle, { anchor }))[0]).toBe(`line 35 ${'y'.repeat(50)}`);
  handle.resize(40, 10);
  expect((await rows(handle, { anchor }))[0]).toBe('y'.repeat(18));
});

test('two attached views at different places each keep their own text through a resize (one anchor per view)', async () => {
  // Review #42831 must-fix 2: lines between the views wrap to different row counts, so no single shift serves both.
  const { handle, emit } = pane('shell_5c0ef109', 40, 6);
  // Even lines are long (98 cells: 3 rows at 40, 1 row at 120); odd lines are short (1 row at any width).
  emit(Array.from({ length: 40 }, (_, i) => i % 2 === 0 ? `L${String(i).padStart(2, '0')} ${'z'.repeat(94)}` : `s${String(i).padStart(2, '0')}`).join('\r\n') + '\r\n$');
  await handle.renderScreen();
  // At 40 cols: 20 long × 3 + 20 short = 80 rows + the prompt row; the screen is 6 rows, so 75 rows of history.
  const historyA = handle.historyLines!('view-a');
  const historyB = handle.historyLines!('view-b');
  const anchorA = historyA - 75 + 4;                // row 4 = the first row of «L02»
  const anchorB = historyB - 75 + 52;               // row 52 = the first row of «L26»
  expect((await rows(handle, { anchor: anchorA, view: 'view-a' }))[0]).toBe(`L02 ${'z'.repeat(36)}`);
  expect((await rows(handle, { anchor: anchorB, view: 'view-b' }))[0]).toBe(`L26 ${'z'.repeat(36)}`);
  handle.resize(120, 6);
  expect((await rows(handle, { anchor: anchorA, view: 'view-a' })).slice(0, 2)).toEqual([`L02 ${'z'.repeat(94)}`, 's03']);
  expect((await rows(handle, { anchor: anchorB, view: 'view-b' })).slice(0, 2)).toEqual([`L26 ${'z'.repeat(94)}`, 's27']);
  // Each view's address space is its own: at 120 cols view-a moved its base by 2 rows and view-b by 26.
  expect(handle.historyLines!('view-b') - handle.historyLines!('view-a')).toBe(24);
  handle.resize(40, 6);
  expect((await rows(handle, { anchor: anchorA, view: 'view-a' }))[0]).toBe(`L02 ${'z'.repeat(36)}`);
  expect((await rows(handle, { anchor: anchorB, view: 'view-b' }))[0]).toBe(`L26 ${'z'.repeat(36)}`);
});

test('the saved history (holder snapshot) is logical lines: wrapped rows joined, no padding cell, re-wrapped where shown', async () => {
  const { handle, emit } = pane('shell_5c0ef106', 21, 4);
  emit(`first ${'w'.repeat(30)}\r\nab가나다라마바사아자차\r\nend\r\n\r\n\r\n\r\n$`);
  expect(await handle.renderScrollback!(10)).toBe(`first ${'w'.repeat(30)}\nab가나다라마바사아자차\nend`);
  expect(wrapText(`first ${'w'.repeat(30)}\nab가나다라마바사아자차\nend`, 21)).toBe(
    `first ${'w'.repeat(15)}\n${'w'.repeat(15)}\nab가나다라마바사아자\n차\nend`,
  );
});

test('wrapAnsiLine carries an open SGR across the cut and closes it at the row end', () => {
  expect(wrapAnsiLine(`${ESC}[1;32mgreen-green${ESC}[0m tail`, 6)).toEqual([
    `${ESC}[1;32mgreen-${ESC}[0m`,
    `${ESC}[1;32mgreen${ESC}[0m `,
    'tail',
  ]);
  expect(wrapAnsiLine('가나다', 5)).toEqual(['가나', '다']);
  expect(wrapAnsiLine('short', 40)).toEqual(['short']);
});

test('10k lines of history reflow within the time budget', async () => {
  const { handle, emit } = pane('shell_5c0ef107', 40, 30);
  const lines = Array.from({ length: 10_000 }, (_, i) => `line ${String(i).padStart(5, '0')} ${'한글'.repeat(20)}`);
  for (let at = 0; at < lines.length; at += 500) emit(lines.slice(at, at + 500).join('\r\n') + '\r\n');
  emit('$');
  await handle.renderScreen();
  const anchor = handle.historyLines!() - 200;
  // The logical line on top before: the top row may be a continuation — then it belongs to the line above the first «line» row.
  const shown = await rows(handle, { anchor });
  const firstLineRow = shown.findIndex((row) => row.startsWith('line '));
  const firstNumber = Number(shown[firstLineRow]!.slice(5, 10));
  const topNumber = firstLineRow === 0 ? firstNumber : firstNumber - 1;
  const started = performance.now();
  handle.resize(120, 30);
  handle.resize(40, 30);
  handle.resize(120, 30);
  const emulatorMs = performance.now() - started;
  const after = (await rows(handle, { anchor }))[0]!;
  expect(after).toBe(`line ${String(topNumber).padStart(5, '0')} ${'한글'.repeat(20)}`);   // the same logical line on top, whole
  expect(emulatorMs).toBeLessThan(1_000);

  const text = lines.join('\n');
  const pureStarted = performance.now();
  const wrapped = wrapText(text, 40);
  const pureMs = performance.now() - pureStarted;
  expect(wrapped.split('\n').length).toBe(30_000);          // 91 cells → 39 (+1 padding) + 40 + 12 at 40 cols
  expect(pureMs).toBeLessThan(1_500);
});
