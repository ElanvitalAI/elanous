import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';
import { TEST_FAKE_LLM_CAPTURE_ENV, TEST_FAKE_LLM_DELAY_MS_ENV, TEST_FAKE_LLM_DELAY_WHEN_ENV, TEST_FAKE_LLM_RESPONSE_RULES_ENV } from '../ux-sim/fake-llm.js';

// PASTE-QUEUE-EXPAND (대표 12-01 09:5x · eln OP TUI): a multi-line paste sent while a turn runs reached the model as the
// composer chip alone — «[Paste #2 · +7 lines · full text]» — and the model answered «只有占位符，未收到实际七行内容».
// Root: the busy path expanded the chip for the steer (paste-fold `expand` releases the original) but queued the CHIP
// text; a steer the turn never absorbed (no tool boundary) drains from the queue after the turn → the chip has no
// original any more → the placeholder is the model's request. E4 (synthetic, test universe, real TUI process):
//   1) a SLOW turn runs; 2) a 7-line bracketed paste + Enter while it runs; 3) the turn ends on its own;
//   4) the drained turn's model request (fake-LLM capture) carries all 7 original lines and no chip.
// Display (same PR): the waiting row and the transcript row show the first 5 lines then «… +2줄».
// Expected values are independent literals (rule 11) — never product constants or render helpers.
const BIN = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
const SLOW = 'PQ-SLOW';
const SLOW_MS = '12000';
const PASTE_LINES = ['PQ-L1 첫 줄', 'PQ-L2 둘째', 'PQ-L3 셋째', 'PQ-L4 넷째', 'PQ-L5 다섯째', 'PQ-L6 여섯째', 'PQ-L7 일곱째'];
const running = (screen: string) => /Turn running|● running|응답 중|esc to interrupt/.test(screen);

test('a 7-line paste sent during a running turn reaches the model in full after the queue drains (E4)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'next-paste-queue-'));
  const capture = join(root, 'requests.jsonl');
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 40, cols: 120,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        [TEST_FAKE_LLM_DELAY_MS_ENV]: SLOW_MS, [TEST_FAKE_LLM_DELAY_WHEN_ENV]: SLOW,
        [TEST_FAKE_LLM_CAPTURE_ENV]: capture,
        [TEST_FAKE_LLM_RESPONSE_RULES_ENV]: JSON.stringify([
          { when: SLOW, text: 'PQ-SLOW-DONE' },
          { when: 'PQ-L7', text: 'PQ-PASTE-ANSWERED' },
        ]),
      },
      ready: { label: 'boot', until: (screen) => /Ctrl\+Q (종료|quit)/.test(screen) },
      steps: [
        { label: 'slow', text: `${SLOW} 시작`, until: running },
        { label: 'paste while busy', chunks: [`\x1b[200~${PASTE_LINES.join('\n')}\x1b[201~`, '\r'], gapMs: 300,
          until: (screen) => screen.includes('대기 1/1 · 나: PQ-L1 첫 줄') },
        { label: 'drained', until: (screen) => screen.includes('PQ-PASTE-ANSWERED'), timeoutMs: 60_000 },
      ],
    });
    const frame = (label: string) => run.frames.find((entry) => entry.label === label)?.screen ?? '';
    const waiting = frame('paste while busy');
    const drained = frame('drained');
    expect(run.exitCode).toBe(0);
    // The model request of the drained turn: the newest user message holds the 7 original lines, never the chip.
    expect(existsSync(capture)).toBe(true);
    const requests = readFileSync(capture, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { messages: Array<{ role: string; content: unknown }> });
    const pasteRequest = requests.find((request) => {
      const last = [...request.messages].reverse().find((message) => message.role === 'user');
      return typeof last?.content === 'string' && last.content.includes('PQ-L1');
    });
    expect(pasteRequest).toBeDefined();
    const sent = JSON.stringify(pasteRequest!.messages);
    for (const line of PASTE_LINES) expect(sent).toContain(line);
    expect(sent).not.toContain('[Paste #');
    // Waiting row: first 5 lines as written, then «… +2줄» (the 6th/7th lines are not on screen there).
    expect(waiting).toContain('대기 1/1 · 나: PQ-L1 첫 줄');
    expect(waiting).toContain('PQ-L5 다섯째');
    expect(waiting).toContain('… +2줄');
    expect(waiting).not.toContain('PQ-L6 여섯째');
    // Transcript row of the drained turn: «❯ » head, folded the same way, never the chip.
    expect(drained).toContain('❯ PQ-L1 첫 줄');
    expect(drained).toContain('… +2줄');
    expect(drained).not.toContain('[Paste #');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
