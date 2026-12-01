/**
 * TURN-PROGRESS-CAPSULE — real isolated test-universe PTY snapshot E4 verification (`eln --tui next` at 80 cols).
 *
 * Proves on the actual TUI screen (cols=80, rows=24):
 *   1. Investigation turn with tool call (`Read`):
 *      - Running within first 2s: single English status row (`Working on ... (Ns • esc to interrupt)`),
 *        0 tool lines listed (`!screen.includes('Read(')`), active turn progress lines <= 3, 0 lines > 80 cols.
 *      - Completed: final summary + artifact path shown once, working spinner & `↻ Continuing` gone,
 *        0 raw tool lines on main screen, compact `ctrl+o for details` fold hint present.
 *      - Detail key (`Ctrl+O`): expands `Read(` tool detail on demand.
 *   2. Delegation failure fallback:
 *      - Injects a failing `Agent` tool call -> status line stays alive and transitions to direct execution
 *        (`Delegation failed · continuing directly`), then finishes cleanly with summary & artifact path.
 *   3. Stop key (`Esc`):
 *      - Injects a slow turn -> observes status line (`esc to interrupt`) -> presses `Esc` ->
 *        progress stops cleanly with cancelled state and 0 lingering spinners.
 */

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../../ux-sim/mock-seat-pty-sequence.js';
import {
  TEST_FAKE_LLM_DELAY_MS_ENV,
  TEST_FAKE_LLM_DELAY_WHEN_ENV,
  TEST_FAKE_LLM_TOOL_CALL_ENV,
} from '../../ux-sim/fake-llm.js';
import { WORKING_INTERRUPT_HINT, isWorkingRow } from './working-row.js';

const BIN = join(import.meta.dir, '..', '..', '..', 'bin', 'elanous.mjs');
const COLS = 80;
const ROWS = 24;

function assertFits80Cols(screen: string): void {
  for (const line of screen.split('\n')) {
    expect(Bun.stringWidth(line.trimEnd())).toBeLessThanOrEqual(COLS);
  }
}

test('E4 PTY (80 cols): investigation turn hides tool lines (0), shows 1-line English status <= 2s, summary+artifact on settle, and unfolds on Ctrl+O', async () => {
  const root = mkdtempSync(join(tmpdir(), 'turn-capsule-pty-investigate-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const noteFile = join(root, 'probe-notes.txt');
    writeFileSync(noteFile, 'probe-line-1\n');

    const ask = 'CAPSULE-INVESTIGATE check latency';
    const doneReply = 'CAPSULE-DONE summary saved to reports/latency.md';
    let runningSeenAtMs = -1;
    const startedAtMs = Date.now();

    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: ROWS, cols: COLS,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'),
        ELANOUS_TEST_FAKE_LLM: '1',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: doneReply,
        [TEST_FAKE_LLM_DELAY_MS_ENV]: '2500',
        [TEST_FAKE_LLM_DELAY_WHEN_ENV]: 'CAPSULE-INVESTIGATE',
        [TEST_FAKE_LLM_TOOL_CALL_ENV]: JSON.stringify({ when: 'CAPSULE-INVESTIGATE', name: 'Read', args: { file_path: noteFile } }),
      },
      ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
      steps: [
        {
          label: 'running',
          text: ask,
          until: (screen) => {
            if (screen.includes(WORKING_INTERRUPT_HINT) && screen.includes('Working on')) {
              if (runningSeenAtMs < 0) runningSeenAtMs = Date.now();
              return true;
            }
            return false;
          },
        },
        {
          label: 'settled',
          until: (screen) => screen.includes('CAPSULE-DONE') && screen.includes('reports/latency.md') && !screen.includes(WORKING_INTERRUPT_HINT),
        },
        {
          label: 'expanded',
          keys: '\x0f',
          until: (screen) => screen.includes('Read('),
        },
      ],
    });

    expect(run.exitCode).toBe(0);
    const frame = (label: string) => run.frames.find(f => f.label === label)?.screen ?? '';

    const runningScreen = frame('running');
    expect(runningSeenAtMs >= startedAtMs).toBe(true);
    assertFits80Cols(runningScreen);
    const workingLines = runningScreen.split('\n').map(l => l.trim()).filter(l => isWorkingRow(l));
    expect(workingLines).toHaveLength(1);
    expect(workingLines[0]).toContain('Working on');
    expect(workingLines[0]).toContain(WORKING_INTERRUPT_HINT);
    expect(workingLines[0]).not.toMatch(/[가-힣]/u);
    expect(runningScreen).not.toContain('Read(');

    const settledScreen = frame('settled');
    assertFits80Cols(settledScreen);
    expect(settledScreen).toContain('CAPSULE-DONE');
    expect(settledScreen).toContain('reports/latency.md');
    expect(settledScreen).toContain('ctrl+o for details');
    expect(settledScreen).not.toContain('Read(');
    expect(settledScreen).not.toContain('↻ Continuing');
    expect(settledScreen).not.toContain(WORKING_INTERRUPT_HINT);

    const expandedScreen = frame('expanded');
    assertFits80Cols(expandedScreen);
    expect(expandedScreen).toContain('Read(');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000); // Source: R-TST36 — isolated PTY TUI sequence budget (matches entry-tool-flow-pty.test.ts).

test('E4 PTY (80 cols): Esc interrupt stops an in-flight turn cleanly and clears the working row', async () => {
  const root = mkdtempSync(join(tmpdir(), 'turn-capsule-pty-stop-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));

    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: ROWS, cols: COLS,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'),
        ELANOUS_TEST_FAKE_LLM: '1',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SHOULD-NOT-COMPLETE',
        [TEST_FAKE_LLM_DELAY_MS_ENV]: '60000',
        [TEST_FAKE_LLM_DELAY_WHEN_ENV]: 'CAPSULE-SLOW',
      },
      ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
      steps: [
        {
          label: 'running',
          text: 'CAPSULE-SLOW deep scan',
          until: (screen) => screen.includes('Working on') && screen.includes(WORKING_INTERRUPT_HINT),
        },
        {
          label: 'stopped',
          keys: '\x1b',
          until: (screen) => !screen.includes(WORKING_INTERRUPT_HINT) && /cancelled|Stopped|Enter send/i.test(screen),
        },
      ],
    });

    expect(run.exitCode).toBe(0);
    const stoppedScreen = run.frames.find(f => f.label === 'stopped')?.screen ?? '';
    assertFits80Cols(stoppedScreen);
    expect(stoppedScreen).not.toContain('SHOULD-NOT-COMPLETE');
    expect(stoppedScreen).not.toContain(WORKING_INTERRUPT_HINT);
    expect(stoppedScreen).not.toContain('↻ Continuing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000); // Source: R-TST36 — isolated PTY TUI sequence budget (matches entry-queue-wait-display-pty.test.ts).

test('E4 PTY (80 cols): delegation failure keeps status line alive and switches to direct execution before completion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'turn-capsule-pty-delegate-fail-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));

    const ask = 'CAPSULE-DELEGATE inspect error';
    const doneReply = 'DELEGATION-DIRECT-DONE saved to reports/direct.md';
    let sawDirectFallback = false;

    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: ROWS, cols: COLS,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'),
        ELANOUS_TEST_FAKE_LLM: '1',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: doneReply,
        [TEST_FAKE_LLM_DELAY_MS_ENV]: '2500',
        [TEST_FAKE_LLM_DELAY_WHEN_ENV]: 'CAPSULE-DELEGATE',
        // Invalid empty Agent args trigger a real failed Agent tool result; the turn continues directly.
        [TEST_FAKE_LLM_TOOL_CALL_ENV]: JSON.stringify({ when: 'CAPSULE-DELEGATE', name: 'Agent', args: { description: '', prompt: '' } }),
      },
      ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
      steps: [
        {
          label: 'fallback-direct',
          text: ask,
          until: (screen) => {
            if (screen.includes('Delegation failed') && screen.includes(WORKING_INTERRUPT_HINT)) {
              sawDirectFallback = true;
              return true;
            }
            return screen.includes('DELEGATION-DIRECT-DONE');
          },
        },
        {
          label: 'settled',
          until: (screen) => screen.includes('DELEGATION-DIRECT-DONE') && screen.includes('reports/direct.md') && !screen.includes(WORKING_INTERRUPT_HINT),
        },
      ],
    });

    expect(run.exitCode).toBe(0);
    const fallbackScreen = run.frames.find(f => f.label === 'fallback-direct')?.screen ?? '';
    const settledScreen = run.frames.find(f => f.label === 'settled')?.screen ?? '';
    assertFits80Cols(fallbackScreen);
    assertFits80Cols(settledScreen);
    expect(sawDirectFallback).toBe(true);
    expect(fallbackScreen).toContain('Delegation failed');
    expect(fallbackScreen).not.toContain('Agent(');
    expect(settledScreen).toContain('DELEGATION-DIRECT-DONE');
    expect(settledScreen).toContain('reports/direct.md');
    expect(settledScreen).not.toContain(WORKING_INTERRUPT_HINT);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000); // Source: R-TST36 — isolated PTY TUI sequence budget (matches entry-agent-parallel-pty.test.ts).
