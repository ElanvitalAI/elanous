// Partial evidence: a single real TUI turn displays the fake provider's response.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TUI-SCREEN-TESTS-SEE-AGAIN',
  title: 'The real terminal displays a single turn response',
  async run(ctx) {
    const root = ctx.universeRoot;
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [join(import.meta.dir, '../../../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root,
      env: {
        ELANOUS_SESSION_ROOT: join(root, 'sessions'),
        ELANOUS_TEST_FAKE_LLM: '1',
        ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1',
        ELANOUS_TEST_FAKE_LLM_RESPONSE: 'SIM-SCREEN-REPLY-8294',
      },
      ready: { label: 'ready', until: 'Ctrl+Q quit', timeoutMs: 30_000 },
      steps: [{ label: 'response', text: 'Sim screen single turn request', until: 'SIM-SCREEN-REPLY-8294', timeoutMs: 30_000 }],
      exitTimeoutMs: 20_000,
    });
    const screen = run.frames[1]?.screen ?? '';
    ctx.recorder.event('single-turn-screen', { exitCode: run.exitCode, requestVisible: screen.includes('Sim screen single turn request'), responseVisible: screen.includes('SIM-SCREEN-REPLY-8294') });
    if (!screen.includes('Sim screen single turn request')) return simWorldFailure('submitted request missing from terminal screen', screen);
    if (!screen.includes('SIM-SCREEN-REPLY-8294')) return simWorldFailure('assistant response missing from terminal screen', screen);
    if (run.exitCode !== 0) return simWorldFailure('terminal did not exit cleanly', `exit code ${run.exitCode}`);
    return { ok: true };
  },
}];
