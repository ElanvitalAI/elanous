import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutopilot, readAutopilotState } from '../session-autopilot/autopilot.js';
import { mockSeatPtySequence } from '../ux-sim/mock-seat-pty-sequence.js';

const BIN = join(import.meta.dir, '..', '..', 'bin', 'elanous.mjs');
test('real Next TUI submits /goal clear and persists the closed goal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'goal-clear-entry-'));
  const file = join(root, 'autopilot.json');
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const pilot = createAutopilot({ file, coordinator: true });
    pilot.refresh();
    expect(pilot.observeMail([{ msgId: 987, sender: 'OP', goal: 'entry path goal' }])).toBe(true);
    const goalId = readAutopilotState(file)!.firstClass!.at(-1)!.id;
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [BIN, '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 30, cols: 110, exitTimeoutMs: 10_000,
      env: { ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_AUTOPILOT_STATE_FILE: file,
        ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1' },
      ready: { label: 'boot', until: s => s.includes('elanous') && s.includes('Enter send') },
      steps: [{ label: 'clear goal', text: '/goal clear',
        until: () => readAutopilotState(file)?.closedFirstClass?.includes(goalId) === true }],
    });
    expect(run.exitCode).toBe(0);
    const reopened = createAutopilot({ file, coordinator: true }); reopened.refresh();
    expect(reopened.state().goal).toBeUndefined();
    expect(reopened.observeMail([{ msgId: 987, sender: 'OP', goal: 'entry path goal' }])).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
