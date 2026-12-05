// ELN-TUI-TYPING-LATENCY (대표 12-05 13:56 «els 안 eln OP 에서 타이핑이 너무 늦다 · 타이핑 불가») — typing while a turn
// runs takes the prompt-only fast path.
//
// S: the input-line fast path (TUI-NEXT-KEYSTROKE-COST PR-1) was idle-only. While a turn ran, every typed key rebuilt
//    the whole frame (history ⊕ stream preview ⊕ tools); the OP seat measured key→echo p95 274 ms while streaming and
//    380 ms in a tool-heavy turn (evidence seat-state/UX/evidence/ELN-OP-TYPING-LATENCY-1205.md).
// C: a typed character changes only the composer rows; the rows around them are the last paint.
// Q: does a key typed during a running turn echo fast on a large history?
// A: seed a real-size history, start a slowly streaming fake turn, type one key at a time while it runs (char by char,
//    not a paste), and time each key from its PTY write to the first output that paints it. p95 < 50 ms.
//
// Budget 50 ms = the ELN-TUI-TYPING-LATENCY done-line (independent literal, not a product constant). Measured per key
// from outside (the in-process tui.input-lag probe logs every slow key but only one fast key in ten — its p95 is not a
// per-key p95).
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';
import { appendMessage, createSession, loadSession } from '../session/index.js';

const BIN = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
const BUSY_KEY_TO_ECHO_BUDGET_MS = 50;
const SEED_TAG = 'BUSYFAST-SEED';
const SEED_MESSAGES = 300;
const SEED_LINES_PER_MESSAGE = 40;
const STREAM_TAG = 'BUSYFAST-STREAM';
// 1200 words × ~20 chars at 24 chars / 40 ms ≈ 40 s of streaming — longer than the typing below.
const STREAM_REPLY = Array.from({ length: 1200 }, (_, i) => `${STREAM_TAG}-${i}`).join(' ');
// «-0-1-2-…-39» typed one character per step: every 6-char window is unique, so the paint of each key is
// recognisable in the PTY output. 110 chars — one prompt line at 200 columns.
const TYPED = Array.from({ length: 40 }, (_, i) => `-${i}`).join('');
const ECHO_WINDOW = 6;

test('keys typed one by one while a turn runs echo under 50 ms at p95 on a large history (busy prompt-only fast path)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'next-busy-prompt-fast-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({
      onboarding: { completed: true },
      errorReports: { enabled: false },
      llm: { memoryJudge: { enabled: false, crossRecall: false } },
      // The seeded history is large on purpose; a turn-start compaction would run its own fake summary first.
      chat: { autoCompact: { enabled: false } },
    }));
    const sessionRoot = join(root, 'sessions');
    mkdirSync(sessionRoot, { recursive: true });
    const seed = createSession({ source: 'tui', title: 'ELN-TUI-TYPING-LATENCY busy seed' }, sessionRoot);
    for (let i = 0; i < SEED_MESSAGES; i++) {
      const body = Array.from({ length: SEED_LINES_PER_MESSAGE }, (_, line) => `${SEED_TAG} ${i}-${line} ${'X'.repeat(56)}`).join('\n');
      appendMessage(seed.id, { role: i % 2 === 0 ? 'user' : 'assistant', content: `${SEED_TAG} message ${i}\n${body}`, ts: new Date().toISOString() }, sessionRoot);
    }
    expect(loadSession(seed.id, sessionRoot)?.messages.length).toBe(SEED_MESSAGES);

    const outputs: { text: string; at: number }[] = [];
    const writes: number[] = [];
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next', '--resume', seed.id],
      root,
      rows: 24,
      cols: 200,
      env: {
        ELANOUS_SESSION_ROOT: sessionRoot,
        ELANOUS_TEST_FAKE_LLM: '1',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_LLM_MODE: 'fake',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: STREAM_REPLY,
        ELANOUS_TEST_FAKE_LLM_CHUNK_SIZE: '24',
        ELANOUS_TEST_FAKE_LLM_CHUNK_DELAY_MS: '40',
      },
      onOutput: (chunk, at) => { outputs.push({ text: chunk, at }); },
      ready: { label: 'ready', timeoutMs: 30_000, until: screen => screen.includes('❯ ') && screen.includes('Ctrl+Q') },
      steps: [
        { label: 'turn-busy', text: 'stream please', enter: true, timeoutMs: 30_000, until: screen => screen.includes('esc to interrupt') },
        ...Array.from(TYPED, (char, index) => ({
          label: `busy-key-${index + 1}`,
          // Called right before the PTY write: the key's start time.
          text: () => { writes.push(performance.now()); return char; },
          enter: false,
          timeoutMs: 10_000,
          until: (screen: string) => screen.replace(/\s+/g, '').includes(`❯${TYPED.slice(0, index + 1)}`),
        })),
      ],
      quitKeys: '\x11',
    });
    expect(run.frames[0]!.screen).toContain(SEED_TAG);
    const last = run.frames.find(f => f.label === `busy-key-${TYPED.length}`)!;
    // Every key was typed while the turn ran (otherwise these would be idle keys).
    expect(last.screen).toContain('esc to interrupt');
    expect(last.screen).not.toContain(`${STREAM_TAG}-1199`);

    const echoMs: number[] = [];
    writes.forEach((writeAt, index) => {
      const typedSoFar = TYPED.slice(0, index + 1);
      const window = typedSoFar.slice(-Math.min(ECHO_WINDOW, typedSoFar.length));
      const echo = outputs.find(o => o.at >= writeAt && o.text.includes(index < ECHO_WINDOW ? `❯ ${window}` : window));
      if (echo) echoMs.push(echo.at - writeAt);
    });
    expect(echoMs.length).toBeGreaterThanOrEqual(TYPED.length - 5); // nearly every key's paint was recognised
    const sorted = [...echoMs].sort((a, b) => a - b);
    const p95 = sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]!;
    expect(p95).toBeLessThan(BUSY_KEY_TO_ECHO_BUDGET_MS);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 150_000);
