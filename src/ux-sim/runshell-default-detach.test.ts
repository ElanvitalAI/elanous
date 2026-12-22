import { expect, test } from 'bun:test';
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from './mock-seat-pty-sequence.js';

test('mode omitted RunShell keeps the turn until a command beyond the former cap finishes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cx2-runshell-default-'));
  writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
  const marker = join(root, 'DONE_DEFAULT_RUNSHELL');
  try {
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [join(import.meta.dir, '../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 40, cols: 100,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_CONFIG_DIR: root,
        ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'DEFAULT_ACK',
        ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({ when: 'DEFAULT_PARENT', name: 'RunShell', args: {
          // #40103 replaced the ten-second default with a shell-specific wait. Cross the old cap within the existing step budget.
          command: ['sh', '-c', 'sleep 12; touch DONE_DEFAULT_RUNSHELL'], cwd: root, approval: 'none',
        } }),
      },
      ready: { label: 'boot', until: 'Ctrl+Q quit' },
      steps: [{
        label: 'command result stays in the original turn', text: 'DEFAULT_PARENT',
        until: screen => {
          if (!screen.includes('Turn done')) return false;
          expect(existsSync(marker)).toBe(true);
          return screen.includes('DEFAULT_ACK');
        },
        timeoutMs: 18000, // 출처: #40103 foreground policy; retain the original RFC-C-10 PTY step budget.
      }],
    });
    expect(run.exitCode).toBe(0);
    expect(existsSync(marker)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 110000); // 출처: original runshell-default-detach PTY outer budget.
