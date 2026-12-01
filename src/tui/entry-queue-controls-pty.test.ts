import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogStore } from '../mss/logging/log-store.js';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';
import { TEST_FAKE_LLM_DELAY_MS_ENV, TEST_FAKE_LLM_DELAY_WHEN_ENV } from '../ux-sim/fake-llm.js';

// ELN-QUEUE-ITEM-CONTROLS (내부 문서 `ELN-STEER-AND-TOOL-WATCHDOG` §6): during a running turn, Up on an
// empty composer opens the queue panel; Tab moves an item between steer and queue, Delete cancels it, Enter takes
// it back into the composer for editing (it leaves the queue, so no drain can send it meanwhile).
const BIN = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
const SLOW = 'QC-SLOW';
// The slow turn must outlive every step of a sequence: with 8 s it ended before the checks on a loaded host (JUD-B 11-18
// 12:00, «Turn done · Q0» on screen, a different test timing out each run). Each test ends the turn itself (Ctrl+C,
// Esc or quit), so a long fake request costs nothing.
// 출처: JUD-B 20261118-1158-ELN-QUEUE-ITEM-CONTROLS-HOLD — runs of 76 s and 131 s; this is past the 90 s test bound.
const SLOW_MS = '120000';
// The footer says «Turn running» only where the wide sentence fits with the folder and version (≥120 columns and a
// short enough path); otherwise the short clause «● running 3s». Either one means the turn is running.
// A running turn: the footer's turn clause, or (status line at the bottom, #38392) the progress row above the input.
const running = (screen: string) => /Turn running|● running|응답 중|esc to interrupt/.test(screen);
const promptRow = (screen: string) => screen.split('\n').filter((row) => row.trimStart().startsWith('❯')).at(-1) ?? '';
// n items waiting: the footer's count («Steer n · Queue 0» / «Sn·Q0»), or — while the turn runs and the bottom line's
// layout has no room for the count (#38392) — the progress row's «· n queued».
const waitingCount = (count: number) => (screen: string) =>
  new RegExp(`Steer ${count} · Queue 0|S${count}·Q0|· ${count} queued\\b`).test(screen);
// The composer from its «❯» row down (a stopped turn puts its own prompt back above the edited text, on a row of its own).
const composerText = (screen: string): string => {
  const rows = screen.split('\n');
  let at = rows.length - 1;
  while (at >= 0 && !rows[at]!.trimStart().startsWith('❯')) at--;
  return at < 0 ? '' : rows.slice(at).join('\n');
};

test('queue panel: Up opens it during a turn, Tab moves steer↔queue, Delete cancels, Enter edits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'next-queue-controls-'));
  // «편집 중 drain 금지» is checked after a quiet window, not the instant the turn stops: a drain that fires a moment
  // later (async) must show up. 출처: #38496 REVIEW-1 must 1 — the steer drain runs on the turn's end; this covers
  // several idle ticks of the TUI loop plus a slow frame.
  const DRAIN_WATCH_MS = 3000;
  let stoppedAt = 0;
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 32, cols: 120,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'QC-DONE', [TEST_FAKE_LLM_DELAY_MS_ENV]: SLOW_MS, [TEST_FAKE_LLM_DELAY_WHEN_ENV]: SLOW,
      },
      ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
      steps: [
        { label: 'slow', text: `${SLOW} 시작`, until: running },
        { label: 'two sent', chunks: ['QC-ONE 첫 말', '\r', 'QC-TWO 둘째 말', '\r'], gapMs: 150,
          until: waitingCount(2) },
        { label: 'panel', keys: '\x1b[A', until: (screen) => screen.includes('QC-ONE') && screen.includes('QC-TWO') && /steer ·|queued ·/.test(screen) },
        // The open panel takes the footer's place, so the rows themselves are the evidence.
        { label: 'toggled', keys: '\t', until: (screen) => /queued · QC-ONE/.test(screen) && /steer · QC-TWO/.test(screen) },
        // The selection followed QC-ONE to its new row; Delete cancels it.
        { label: 'cancelled', keys: '\x1b[3~', until: (screen) => !screen.includes('QC-ONE') && /steer · QC-TWO/.test(screen) },
        { label: 'edit', keys: '\r', until: (screen) => screen.includes('Editing queued item') },
        // «편집 중 drain 금지»: the turn ends while the item is being edited — nothing is sent; the text stays in the composer.
        { label: 'turn ended while editing', keys: '\x03', until: (screen) => { if (!stopped(screen)) return false; stoppedAt = Date.now(); return true; } },
        // Only after the quiet window: the text is still in the composer and no QC-TWO turn appeared meanwhile.
        { label: 'nothing drained', text: '', enter: false,
          until: (screen) => Date.now() - stoppedAt >= DRAIN_WATCH_MS && stopped(screen) && composerText(screen).includes('QC-TWO'),
          timeoutMs: DRAIN_WATCH_MS * 3 },
      ],
    });
    const frame = (label: string) => run.frames.find((entry) => entry.label === label)?.screen ?? '';
    expect(run.exitCode).toBe(0);
    // Both sends wait as steers by default (#38023) and the footer splits the count.
    expect(waitingCount(2)(frame('two sent'))).toBe(true);
    expect(frame('panel')).toContain('Tab steer↔queue · Delete cancel · Enter edit · Esc close');
    // Tab moved QC-ONE to queue; steer rows stay first (invariant 1).
    const toggled = frame('toggled').split('\n');
    expect(toggled.findIndex((row) => row.includes('steer · QC-TWO'))).toBeLessThan(toggled.findIndex((row) => row.includes('queued · QC-ONE')));
    // Enter took the remaining item into the composer and closed the panel; nothing is left to drain.
    const edited = frame('edit');
    expect(promptRow(edited)).toContain('QC-TWO');
    expect(edited).not.toContain('steer · QC-TWO');
    expect(edited).not.toMatch(/Steer [1-9]|Queue [1-9]|S[1-9]·|Q[1-9]\b/);
    // The turn ended while editing: the edited text is still in the composer and never became a turn of its own.
    const after = frame('nothing drained');
    expect(run.frames.find((entry) => entry.label === 'nothing drained')).toBeDefined();
    expect(composerText(after)).toContain('QC-TWO 둘째 말');
    expect(after.split('\n').some((row) => /^\s*>\s*QC-TWO/.test(row))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000); // Source: #38496 — matches 90s PTY test bound in this file

test('#38095 r1: typing with the panel open closes it and goes to the composer; Backspace and Enter never touch an item', async () => {
  const root = mkdtempSync(join(tmpdir(), 'next-queue-controls-typing-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const waiting = waitingCount;
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 32, cols: 120,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'QC-DONE', [TEST_FAKE_LLM_DELAY_MS_ENV]: SLOW_MS, [TEST_FAKE_LLM_DELAY_WHEN_ENV]: SLOW,
      },
      ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
      steps: [
        { label: 'slow', text: `${SLOW} 시작`, until: running },
        { label: 'one sent', text: 'QC-KEEP 남길 말', until: waiting(1) },
        { label: 'panel', keys: '\x1b[A', until: (screen) => /steer · QC-KEEP/.test(screen) },
        // A letter closes the panel and lands in the composer.
        { label: 'typed', text: 'x', enter: false, until: (screen) => promptRow(screen).includes('x') && !/steer · QC-KEEP/.test(screen) },
        // Backspace deletes the letter; the waiting item is still there.
        { label: 'backspace', keys: '\x7f', until: (screen) => !promptRow(screen).includes('x') && waiting(1)(screen) },
        // A new line sent with Enter is a new item; the draft and the old item are both kept.
        { label: 'new line', text: 'QC-NEW 새 말', until: waiting(2) },
      ],
    });
    const frame = (label: string) => run.frames.find((entry) => entry.label === label)?.screen ?? '';
    expect(run.exitCode).toBe(0);
    expect(frame('typed')).not.toContain('Editing queued item');
    expect(frame('backspace')).not.toContain('Queued item cancelled');
    expect(waitingCount(2)(frame('new line'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000); // Source: #38496 — matches 90s PTY test bound in this file

// ELN-QUEUE-ITEM-CONTROLS live check (11-18, #38369): Esc on the open panel must close only the panel — the turn keeps
// running and nothing leaves the queue. It used to reach the busy-turn handler first: the turn stopped and an item went
// to the composer. Ctrl+C remains the interrupt with the panel open; with no panel, Esc interrupts as before.
const ESC_ENV = (root: string) => ({
  ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
  ELANOUS_TEST_FAKE_LLM_RESPONSE: 'QC-DONE', [TEST_FAKE_LLM_DELAY_MS_ENV]: SLOW_MS, [TEST_FAKE_LLM_DELAY_WHEN_ENV]: SLOW,
});
const twoWaiting = waitingCount(2);
const stopped = (screen: string) => /중단|Stopped|Interrupted|cancelled/.test(screen);
async function escRun(steps: Parameters<typeof mockSeatPtySequence>[0]['steps']) {
  const root = mkdtempSync(join(tmpdir(), 'next-queue-controls-esc-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    return await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 32, cols: 120, env: ESC_ENV(root),
      ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
      steps,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const toPanel = [
  { label: 'slow', text: `${SLOW} 시작`, until: running },
  { label: 'two sent', chunks: ['QC-ONE 첫 말', '\r', 'QC-TWO 둘째 말', '\r'], gapMs: 150, until: twoWaiting },
  { label: 'panel', keys: '\x1b[A', until: (screen: string) => /steer · QC-ONE/.test(screen) && /steer · QC-TWO/.test(screen) },
];

test('Esc on the open queue panel closes it; the turn keeps running and both items still wait', async () => {
  // The turn's own progress row («⠇ Thinking (7s • esc to interrupt) · 2 queued») is the running evidence: the footer
  // keeps the panel's «Queue closed» answer as its status until the next event, so the footer is not the place to look.
  const progress = (screen: string) => {
    const match = /\((\d+)s • esc to interrupt\) · 2 queued/.exec(screen);
    return match ? Number(match[1]) : undefined;
  };
  let secondsAtEsc: number | undefined;
  // 출처: #38369 — the progress row counts whole seconds; this many more after Esc = the same turn kept running.
  const STILL_RUNNING_SECONDS = 2;
  // 출처: #38369 — room for those seconds plus a slow frame on a loaded host.
  const STILL_RUNNING_TIMEOUT_MS = 8000;
  const run = await escRun([
    ...toPanel,
    { label: 'esc', keys: '\x1b', until: (screen) => {
      // The panel is gone: no item rows, no panel header. («Queue closed» is a footer note, and while the turn runs the
      // bottom line's layout may have no room for it — #38392 — so it is not the evidence.)
      if (/steer · QC-ONE/.test(screen) || /Queue · ↑↓ select/.test(screen)) return false;
      secondsAtEsc = progress(screen);
      return secondsAtEsc !== undefined;
    } },
    { label: 'still running', text: '', enter: false, until: (screen) => (progress(screen) ?? -1) >= (secondsAtEsc ?? 0) + STILL_RUNNING_SECONDS,
      timeoutMs: STILL_RUNNING_TIMEOUT_MS },
  ]);
  expect(run.exitCode).toBe(0);
  const frame = (label: string) => run.frames.find((entry) => entry.label === label)?.screen ?? '';
  for (const label of ['esc', 'still running']) {
    expect(stopped(frame(label))).toBe(false);
    expect(frame(label)).not.toContain('Editing queued item');
    expect(twoWaiting(frame(label))).toBe(true);
  }
  expect(progress(frame('still running'))! - secondsAtEsc!).toBeGreaterThanOrEqual(STILL_RUNNING_SECONDS);
}, 90_000);

test('Ctrl+C with the queue panel open still interrupts the turn', async () => {
  const run = await escRun([...toPanel, { label: 'ctrl-c', keys: '\x03', until: stopped }]);
  expect(run.exitCode).toBe(0);
  expect(stopped(run.frames.find((entry) => entry.label === 'ctrl-c')?.screen ?? '')).toBe(true);
}, 90_000);

test('Esc with no panel open still interrupts the running turn (unchanged)', async () => {
  const run = await escRun([
    { label: 'slow', text: `${SLOW} 시작`, until: running },
    { label: 'esc', keys: '\x1b', until: stopped },
  ]);
  expect(run.exitCode).toBe(0);
  expect(stopped(run.frames.find((entry) => entry.label === 'esc')?.screen ?? '')).toBe(true);
}, 90_000);

// ELN-QUEUE-ITEM-CONTROLS (JUD-B #224992 / #224995): 3 queued items injected → 1 steer↔queue toggle + 1 cancel + 1 edit
// reflected on screen with status-line counts matching the real queue, followed by a NATURAL turn completion while
// editing → remaining queued item does NOT drain and logs.db records `queue-drain-held-by-edit` internally.
test('3 items: Tab toggle, Delete cancel, Enter edit, then natural turn completion holds remaining queue drain and logs hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'next-queue-controls-3items-'));
  const naturalDelayMs = '10000'; // Source: #38496 — natural turn completion window for 3-item PTY test
  const drainWatchMs = 3000; // Source: #38496 — post-completion quiet window matching DRAIN_WATCH_MS above
  let doneAt = 0;
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 32, cols: 120,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'QC-DONE', [TEST_FAKE_LLM_DELAY_MS_ENV]: naturalDelayMs, [TEST_FAKE_LLM_DELAY_WHEN_ENV]: SLOW,
      },
      ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
      steps: [
        { label: 'slow', text: `${SLOW} 시작`, until: running },
        { label: 'three sent', chunks: ['QC-ONE 첫 말', '\r', 'QC-TWO 둘째 말', '\r', 'QC-THREE 셋째 말', '\r'], gapMs: 150, // Source: #38496 — matches line 55 send pacing
          until: waitingCount(3) },
        { label: 'panel3', keys: '\x1b[A',
          until: (screen) => /steer · QC-ONE/.test(screen) && /steer · QC-TWO/.test(screen) && /steer · QC-THREE/.test(screen) },
        // 1 toggle: QC-ONE moves steer → queue (selection follows QC-ONE to row 3).
        { label: 'toggled', keys: '\t',
          until: (screen) => /▸ queued · QC-ONE/.test(screen) && /steer · QC-TWO/.test(screen) && /steer · QC-THREE/.test(screen) },
        // Move up to QC-THREE and cancel it (1 cancel).
        { label: 'select-three', keys: '\x1b[A', until: (screen) => /▸ steer · QC-THREE/.test(screen) },
        { label: 'cancelled', keys: '\x1b[3~',
          until: (screen) => !screen.includes('QC-THREE') && /steer · QC-TWO/.test(screen) && /queued · QC-ONE/.test(screen) },
        // Move up to QC-TWO and press Enter to edit it (1 edit), leaving QC-ONE still queued.
        { label: 'select-two', keys: '\x1b[A', until: (screen) => /▸ steer · QC-TWO/.test(screen) },
        { label: 'edit', keys: '\r',
          until: (screen) => screen.includes('Editing queued item') && promptRow(screen).includes('QC-TWO') },
        // Natural turn completion arrives while editing QC-TWO: QC-DONE renders, drain is held for remaining QC-ONE.
        { label: 'natural-done', text: '', enter: false,
          until: (screen) => { if (!screen.includes('QC-DONE')) return false; doneAt = Date.now(); return true; },
          timeoutMs: 25_000 }, // Source: #38496 — naturalDelayMs (10s) + loaded-host margin
        { label: 'held-after-done', text: '', enter: false,
          until: (screen) => Date.now() - doneAt >= drainWatchMs && screen.includes('QC-DONE') && composerText(screen).includes('QC-TWO'),
          timeoutMs: drainWatchMs * 3 },
      ],
    });
    const frame = (label: string) => run.frames.find((entry) => entry.label === label)?.screen ?? '';
    expect(run.exitCode).toBe(0);
    expect(waitingCount(3)(frame('three sent'))).toBe(true);
    const toggledLines = frame('toggled').split('\n');
    expect(toggledLines.findIndex((row) => row.includes('steer · QC-TWO'))).toBeLessThan(toggledLines.findIndex((row) => row.includes('queued · QC-ONE')));
    expect(frame('cancelled')).not.toContain('QC-THREE');

    const held = frame('held-after-done');
    expect(held).toContain('QC-DONE');
    expect(composerText(held)).toContain('QC-TWO 둘째 말');
    // Status line reflects the 1 remaining queued item (QC-ONE, 0 steers) and QC-ONE was never drained into a turn.
    expect(/Queue 1|\bQ1\b|· 1 queued/.test(held)).toBe(true);
    expect(held.split('\n').some((row) => /^\s*>\s*QC-ONE/.test(row))).toBe(false);
    expect(held.split('\n').some((row) => /^\s*>\s*QC-TWO/.test(row))).toBe(false);

    // Internal instrumentation proof in logs.db (JUD-B #224995): edit start + drain hold on natural turn completion.
    const store = LogStore.openReadOnly(join(root, 'logs', 'logs.db'));
    try {
      const rows = store.query({ limit: 20_000 }) // Source: src/tui/capsule-done-knock-scope-pty.test.ts:50
        .filter((row) => row.category === 'tui.next')
        .map((row) => ({ event: row.event, data: row.data ? JSON.parse(row.data) as Record<string, unknown> : {} }));
      const editStarted = rows.find((row) => row.event === 'queue-edit-started');
      expect(editStarted).toBeDefined();
      expect(editStarted!.data.queued).toBe(1);
      const drainHeld = rows.find((row) => row.event === 'queue-drain-held-by-edit' || row.event === 'queue-dispatch-held-by-edit' || row.event === 'queue-wake-held-by-edit');
      expect(drainHeld).toBeDefined();
      expect(drainHeld!.data.editingId).toBe(editStarted!.data.id);
      expect(drainHeld!.data.count ?? drainHeld!.data.queued).toBe(1);
    } finally {
      store.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000); // Source: #38496 — matches 90s PTY test bound in this file
