import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { firstSeatShellGap, type SeatShellEvidence } from './shell-worker-seat-evidence.js';

const root = mkdtempSync(join(tmpdir(), 'shell-worker-seat-'));
const started = join(root, 'shell-started');
const finished = join(root, 'shell-finished');
const evidence: SeatShellEvidence = {};
const command = ['sh', '-c', 'date +%s > shell-started; sleep 20; echo SEAT_SHELL_DONE; date +%s > shell-finished'];
console.log(JSON.stringify({ tool: 'RunShell', command }));
try {
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    onboarding: { completed: true },
    errorReports: { enabled: false },
  }));
  const run = await mockSeatPtySequence({
    executable: process.execPath,
    args: [join(import.meta.dir, '../../../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
    root,
    rows: 40,
    cols: 100,
    env: {
      ELANOUS_SESSION_ROOT: join(root, 'sessions'),
      ELANOUS_CONFIG_DIR: root,
      ELANOUS_TEST_FAKE_LLM: '1',
      ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
      ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SEAT_SHELL_ACK',
      ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify({
        when: 'SEAT_SHELL_PROBE',
        name: 'RunShell',
        args: { command, approval: 'none' },
      }),
    },
    ready: { label: 'boot', until: 'Ctrl+Q quit' },
    steps: [
      {
        label: 'parent settles while RunShell is active',
        text: 'SEAT_SHELL_PROBE',
        until: (screen) => {
          if (!existsSync(started)) return false;
          if (existsSync(finished)) {
            evidence.settledBeforeExit = false;
            return true;
          }
          if (!/Turn done|○ done/.test(screen)) return false;
          evidence.settledBeforeExit = true;
          return true;
        },
        timeoutMs: 35_000,
      },
      {
        label: 'RunShell writes its completion marker',
        until: () => existsSync(finished) && readFileSync(finished, 'utf8').endsWith('\n'),
        timeoutMs: 30_000,
      },
    ],
  });
  console.log(JSON.stringify({ exitCode: run.exitCode, entrySha256: run.entrySha256, frames: run.frames }));
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
} finally {
  if (existsSync(started) && existsSync(finished)) {
    const start = readFileSync(started, 'utf8').trim();
    const finish = readFileSync(finished, 'utf8').trim();
    if (/^\d+$/.test(start) && /^\d+$/.test(finish)) {
      evidence.elapsedMs = (Number(finish) - Number(start)) * 1_000;
    }
  }
  const gap = firstSeatShellGap(evidence);
  console.log(JSON.stringify({ evidence, firstGap: gap ?? null }));
  if (gap) process.exitCode = 1;
  rmSync(root, { recursive: true, force: true });
}
