import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';

test('a single submitted turn renders the assistant response on the real terminal screen', async () => {
  const root = mkdtempSync(join(tmpdir(), 'single-turn-screen-'));
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const result = await mockSeatPtySequence({
      executable: process.execPath,
      args: [join(import.meta.dir, '../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root,
      env: {
        ELANOUS_TEST_FAKE_LLM: '1',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SCREEN-REPLY-8472',
        ELANOUS_SESSION_ROOT: join(root, 'sessions'),
      },
      ready: { label: 'boot', until: (screen) => screen.includes('❯ ') && /Ctrl\+Q (종료|quit)/.test(screen), timeoutMs: 30_000 }, // 출처: #37153 live PTY readiness bound — fake-provider TUI boot marker.
      steps: [{ label: 'assistant reply', text: 'Please respond to this single turn.', until: 'SCREEN-REPLY-8472', timeoutMs: 30_000 }], // 출처: #37153 live PTY step bound — fake-provider response screen.
      exitTimeoutMs: 20_000,
    });
    expect(result.frames[1]?.screen).toContain('SCREEN-REPLY-8472');
    expect(result.exitCode).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 75_000);
