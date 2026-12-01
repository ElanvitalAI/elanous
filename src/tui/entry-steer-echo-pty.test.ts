import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';
import {
  TEST_FAKE_LLM_DELAY_MS_ENV, TEST_FAKE_LLM_DELAY_WHEN_ENV, TEST_FAKE_LLM_TOOL_CALL_ENV,
} from '../ux-sim/fake-llm.js';

// TUI-STEER-ECHO-BELOW-LATEST-TOOL (대표 11-30 16:1x) — one PTY scene: a tool turn runs, the person types a line, the line
// joins at the tool-result boundary. On screen the person's line sits BELOW the turn's latest tool row (not right under
// the turn's own line, above the tools), while the turn still runs and after it settles. Literal screen text only.
const BIN = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
const SLOW = 'ECHO-SLOW';
const TURN_LINE = `${SLOW} open the notes`;
const STEER_LINE = `${SLOW} also the log`;

test('a joined line echoes under the latest tool row, during the turn and after it settles', async () => {
  const root = mkdtempSync(join(tmpdir(), 'next-steer-echo-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const notes = join(root, 'echo-notes.txt');
    writeFileSync(notes, 'notes line\n');
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 32, cols: 100,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'),
        ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'ECHO-DONE',
        [TEST_FAKE_LLM_DELAY_MS_ENV]: '6000', [TEST_FAKE_LLM_DELAY_WHEN_ENV]: SLOW,
        [TEST_FAKE_LLM_TOOL_CALL_ENV]: JSON.stringify({ when: SLOW, name: 'Read', args: { file_path: notes } }),
      },
      ready: { label: 'boot', until: (s) => s.includes('elanous') && s.includes('Enter send') },
      steps: [
        { label: 'steer-waiting', chunks: ['\x0f', TURN_LINE, '\r', STEER_LINE, '\r'], gapMs: 350, until: (s) => s.includes('steer pending') },
        // The line joined (pending mark gone) and the next model request — which carries it — is still running.
        { label: 'joined-running', until: (s) => !s.includes('steer pending') && s.includes(`❯ ${STEER_LINE}`) && !s.includes('ECHO-DONE') },
        { label: 'settled', until: (s) => s.includes('ECHO-DONE') && !s.includes('steer pending') },
      ],
    });
    expect(run.exitCode).toBe(0);
    const order = (label: string) => {
      const lines = (run.frames.find((frame) => frame.label === label)?.screen ?? '').split('\n').map((line) => line.trimEnd());
      return {
        turn: lines.findIndex((line) => line.includes(`❯ ${TURN_LINE}`)),
        reads: lines.flatMap((line, index) => line.includes('Read(') ? [index] : []),
        echo: lines.findIndex((line) => line.includes(`❯ ${STEER_LINE}`)),
        echoes: lines.filter((line) => line.includes(`❯ ${STEER_LINE}`)).length,
      };
    };
    // While the turn runs: the first Read (done before the join) is above the person's line, not below it.
    const running = order('joined-running');
    expect(running.turn).toBeGreaterThanOrEqual(0);
    expect(running.reads.length).toBeGreaterThanOrEqual(1);
    expect(running.reads[0]!).toBeGreaterThan(running.turn);
    expect(running.echo).toBeGreaterThan(running.reads[0]!);
    expect(running.echoes).toBe(1);
    // Settled: Read (before the join) · the person's line · Read (the call the joined line asked for).
    const settled = order('settled');
    expect(settled.reads.length).toBe(2);
    expect(settled.reads[0]!).toBeGreaterThan(settled.turn);
    expect(settled.echo).toBeGreaterThan(settled.reads[0]!);
    expect(settled.reads[1]!).toBeGreaterThan(settled.echo);
    expect(settled.echoes).toBe(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
