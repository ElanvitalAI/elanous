// ELS-FIRST-RUN acceptance — red tests for the first `els` run on an empty ledger (OP orders/ELS-FIRST-RUN-UX-1119, UX seat).
// These run red until the HAND-ELN-ELS implementation lands: the hint line is English (this file fixes the wording), the
// SGR bytes must reach the attached terminal untouched, and key→screen latency must stay under 50ms p95.
// 출처: ~/elanous-hq/seat-state/OP/orders/ELS-FIRST-RUN-UX-1119.md «① 수용 시험» — red on main, green after the implementation PR.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
// A Unix socket path holds at most 103 bytes (macOS): the land train's long TMPDIR puts the els server/holder socket
// under <state>/els/ over it, so a state dir under a long TMPDIR falls back to /tmp (each test removes its own dir).
const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
import { expect, test } from 'bun:test';
import { buttonsLayout } from './attach-buttons.js';
import { requestEls } from '../els/client.js';
import { elsSocketPath } from '../els/server.js';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';

const BIN = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');

// NUMGUARD — timeout literals get named constants (동작 0 변경, OP ⚡ #38964 수리 · #38971 상수화 꼴)
/** 출처: #37153 live PTY readiness bound — 셸 프롬프트(`│…$`)가 화면에 뜰 때까지의 여유. */
const READY_TIMEOUT_MS = 30_000;
/** 출처: #37153 live PTY step bound — ready 직후 즉시 렌더되는 정지 화면(안내줄), 왕복 불필요. */
const HINT_TIMEOUT_MS = 5_000;
/** 출처: #37153 live PTY step bound — 셸 프롬프트로 한 번 왕복하는 여유. */
const STEP_TIMEOUT_MS = 15_000;
/** 출처: #37153 live PTY 시험 감싸개 — mock PTY 시퀀스 전체 상한(ready+steps+quit). */
const TEST_TIMEOUT_MS = 120_000;
/** 출처: #37153 live PTY p95 시험 감싸개 — 20샘플 지연 측정 전체 상한. */
const P95_TEST_TIMEOUT_MS = 300_000;

/** The one-line English hint the status line must show verbatim (UX-fixed wording — OP order ②). The status line is CUT
 *  TO THE WIDTH (attach-app.ts statusText · ELS-FIRST-RUN-FU3 ①): the build label (`0.3.34-dev.0 · dev · 261124_1154 · ` —
 *  version · channel · stamp, measured 11-24) rides left of the hint, so at 120 cols the tail of the hint falls off — the
 *  row must show a leading part of this literal, at least «ctrl+b ? shortcuts · c new shell» (ELS-SHORTCUTS-POPUP puts it first). */
export const FIRST_RUN_HINT = 'ctrl+b ? shortcuts · c new shell · a chat · s list · j/k move · x close · q quit';
const HINT_KEPT = 'ctrl+b ? shortcuts · c new shell';
/** The build label the status line puts left of the hint: `0.3.xx(-dev.y)? · dev · <스탬프> · ` (version · channel · stamp). */
const BUILD_LABEL_PREFIX = /^\s*(?:\d+(?:\.\d+)+(?:-dev\.\d+)? · )?(?:dev · )?(?:\d{6}(?:_\d{4})? · )?/;

/** The bottom row at 120 cols: build label (optional) · FIRST_RUN_HINT, blank padding, then the exit/background buttons (attach-buttons.ts layout). */
const isHintRow = (line: string): boolean => {
  const row = line.trimEnd();
  const buttons = buttonsLayout(120).text.trimEnd();
  if (!row.endsWith(buttons)) return false;
  const body = row.slice(0, row.length - buttons.length);
  const label = BUILD_LABEL_PREFIX.exec(body)?.[0] ?? '';
  const shown = body.slice(label.length).trimEnd();
  return shown.startsWith(HINT_KEPT) && FIRST_RUN_HINT.startsWith(shown);
};

/** The production ledger this test must never touch (~/.elanous/els/journal.json → ELANOUS_STATE_DIR). */
const prodJournal = process.env.HOME ? join(process.env.HOME, '.elanous', 'els', 'journal.json') : '';
const prodPaneCount = (): number => {
  try { return (JSON.parse(readFileSync(prodJournal, 'utf8')) as { panes: unknown[] }).panes.length; } catch { return 0; }
};

test('first run at 80x24 shows the literal quit and help hints on screen', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-hint80-'));
  try {
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test-state-dir', '{root}', 'side'],
      root, rows: 24, cols: 80,
      env: { SHELL: '/bin/sh', NODE_ENV: 'development' },
      ready: { label: 'shell-attached', timeoutMs: READY_TIMEOUT_MS, until: (screen) => screen.split('\n').some((line) => line.includes('│') && line.includes('$')) },
      steps: [{ label: 'full-hint', text: '', until: (screen) => (screen.split('\n').at(-1) ?? '').includes('q quit · ? help'), timeoutMs: HINT_TIMEOUT_MS }],
      quitKeys: '\u0002q',
    });
    expect(run.exitCode).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, TEST_TIMEOUT_MS);

test('first run: bare els on an empty state dir opens exactly one shell pane, attaches to it, and the English hint line is the last line', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-first-'));
  const folder = basename(root);
  const panesBefore = prodPaneCount();
  let pid = 0;
  try {
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test-state-dir', '{root}', 'side'],
      root, rows: 24, cols: 120,
      env: { SHELL: '/bin/sh', NODE_ENV: 'development' },
      ready: { label: 'shell-attached', timeoutMs: READY_TIMEOUT_MS, until: (screen) => screen.split('\n').some((line) => line.includes('│') && line.includes('$')) }, // 출처: #37153 live PTY readiness bound
      steps: [
        // ② the hint line, verbatim, at the left of the visible last line. Since #39036 the same row carries the
        //   « ⏏ 백그라운드  ✕ 종료 » buttons at its right edge, so the row is hint · blank padding · buttons (the
        //   captured line also carries the reverse-video row's trailing padding) — nothing else may be on it.
        { label: 'hint-line', text: '', until: (screen) => isHintRow(screen.split('\n').at(-1) ?? ''), timeoutMs: HINT_TIMEOUT_MS }, // 출처: #37153 live PTY step bound — ready 직후 즉시 렌더되는 정지 화면, 왕복 불필요
      ],
      quitKeys: '\u0002q',
    });
    expect(run.exitCode).toBe(0);
    // ① exactly one pane, alive — the ledger (`ls`) is the truth, not the paint
    const socket = elsSocketPath(root);
    pid = Number((await requestEls(socket, { op: 'ping' })).message.match(/pid (\d+)/)?.[1]);
    expect(Number.isNaN(pid)).toBe(false);
    const listed = JSON.parse((await requestEls(socket, { op: 'ls' })).message) as { panes: { ptyId: string; state: string }[] };
    expect(listed.panes).toHaveLength(1);
    expect(listed.panes.map((p) => [p.state === 'exited', p.ptyId !== ''])).toEqual([[false, true]]);
    // ⑤ the run left the production ledger untouched
    expect(prodPaneCount()).toBe(panesBefore);
    // evidence: the last screen keeps the marker for the report
    expect(run.frames.at(-1)!.screen).toContain(folder);
  } finally {
    if (pid > 0) { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
    rmSync(root, { recursive: true, force: true });
  }
}, TEST_TIMEOUT_MS);

test('first run: SGR colours survive the attach — \\e[31m…\\e[0m from the pane reaches the terminal bytes', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-sgr-'));
  let pid = 0;
  try {
    let sawRed = false;
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test-state-dir', '{root}', 'side'],
      root, rows: 24, cols: 120,
      env: { SHELL: '/bin/sh', NODE_ENV: 'development' },
      ready: { label: 'shell-attached', timeoutMs: READY_TIMEOUT_MS, until: (screen) => screen.split('\n').some((line) => line.includes('│') && line.includes('$')) }, // 출처: #37153 live PTY readiness bound
      onOutput: (chunk) => { if (chunk.includes('\u001b[31m')) sawRed = true; },
      steps: [
        { label: 'red-printed', text: `printf '\\e[31mred\\e[0m'`, until: (screen) => screen.split('\n').some((line) => line.includes('│red')), timeoutMs: STEP_TIMEOUT_MS }, // 출처: #37153 live PTY step bound — 셸 프롬프트 왕복 여유
      ],
      quitKeys: '\u0002q',
    });
    expect(run.exitCode).toBe(0);
    // ③ the attach view must forward the pane's SGR escape bytes, not strip them
    expect(sawRed).toBe(true);
  } finally {
    if (pid > 0) { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
    rmSync(root, { recursive: true, force: true });
  }
}, TEST_TIMEOUT_MS);

test('first run: key→screen echo latency p95 ≤ 50ms (20 samples, measured on the raw attach frames)', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-p95-'));
  let pid = 0;
  try {
    // The device measures write→output-chunk latencies (onStepInput fires after the typed text, before Enter).
    const samples: number[] = [];
    let typedAt = 0;
    // Current-step marker + first-matching-chunk filter: only the FIRST chunk containing THIS step's marker
    // (e.g. LAT_7_) after the key (onStepInput) is a sample. The elanous TUI repaints the pane on a ~150ms
    // cadence, so later chunks re-emit the same marker line at +150/235/272ms — harness repaint noise,
    // not key→screen-echo latency (which arrives within ~2-5ms of the key).
    let currentMarker = '';
    let armed = false;
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test-state-dir', '{root}', 'side'],
      root, rows: 24, cols: 120,
      env: { SHELL: '/bin/sh', NODE_ENV: 'development' },
      ready: { label: 'shell-attached', timeoutMs: READY_TIMEOUT_MS, until: (screen) => screen.split('\n').some((line) => line.includes('│') && line.includes('$')) }, // 출처: #37153 live PTY readiness bound
      onStepInput: (label, atMs) => { typedAt = atMs; currentMarker = `LAT_${label.slice('lat-'.length)}_`; armed = true; },
      onOutput: (chunk, atMs) => {
        if (armed && chunk.includes(currentMarker)) { samples.push(atMs - typedAt); armed = false; }
      },
      steps: Array.from({ length: 20 }, (_, i) => ({
        label: `lat-${i}`,
        // `text` is written, then (after 150ms) Enter; the echo of the marker line is the measured frame
        text: `echo LAT_${i}_${Date.now() % 1000}`,
        until: (screen: string) => screen.split('\n').some((line: string) => line.includes(`│LAT_${i}_`)),
        timeoutMs: STEP_TIMEOUT_MS, // 출처: #37153 live PTY step bound — 셸 프롬프트 왕복 여유
      })),
      quitKeys: '\u0002q',
    });
    expect(run.exitCode).toBe(0);
    expect(samples.length).toBeGreaterThanOrEqual(10);
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))];
    // ④ OP order: keys must show up on screen within 50ms p95
    expect(p95).toBeLessThanOrEqual(50);
  } finally {
    if (pid > 0) { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } }
    rmSync(root, { recursive: true, force: true });
  }
}, P95_TEST_TIMEOUT_MS);
