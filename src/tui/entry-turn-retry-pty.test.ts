import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';

test('repeated transient failures retain the retry count and stop at the limit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'turn-retry-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false }, llm: { provider: 'ollama' } }));
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [join(import.meta.dir, '../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 24, cols: 120,
      env: { ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', ELANOUS_TEST_FAKE_LLM_FAIL_WHEN: 'timeout' },
      ready: { label: 'ready', until: 'Ctrl+Q quit' },
      steps: [
        { label: 'first', text: 'timeout', until: 'Retrying (1/3' },
        { label: 'second', until: 'Retrying (2/3' },
        { label: 'third', until: 'Retrying (3/3' },
        { label: 'limit', until: 'Retry limit reached: No response; timed out' },
      ],
    });
    expect(run.exitCode).toBe(0);
    expect(run.frames.at(-1)?.screen).toContain('Retry limit reached: No response; timed out');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 150000);
