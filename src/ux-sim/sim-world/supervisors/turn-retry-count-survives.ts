// Partial evidence: the real TUI retries a failing fake provider through its cap.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mockSeatPtySequence } from '../../mock-seat-pty-sequence.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TURN-RETRY-COUNT-SURVIVES',
  title: 'Repeated provider failures stop at the retry limit',
  async run(ctx) {
    const root = ctx.universeRoot;
    writeFileSync(join(root, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false }, llm: { provider: 'ollama' } }));
    const dir = join(root, '.elanous', 'debug');
    const readRows = () => !existsSync(dir) ? [] : readdirSync(dir).filter(file => file.startsWith('debug-')).flatMap(file =>
      readFileSync(join(dir, file), 'utf8').split('\n').filter(line => line.includes('tui.turn-retry')).map(line => JSON.parse(line)));
    const run = await mockSeatPtySequence({
      executable: process.execPath,
      args: [join(import.meta.dir, '../../../../bin/elanous.mjs'), '--test={root}', '--config-dir', '{root}', '--test-state-dir', '{root}', '--tui', 'next'],
      root, rows: 24, cols: 120,
      env: { ELANOUS_SESSION_ROOT: join(root, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', ELANOUS_TEST_FAKE_LLM_FAIL_WHEN: 'timeout' },
      ready: { label: 'ready', timeoutMs: 30000, until: 'Ctrl+Q quit' },
      steps: [
        { label: 'first', text: 'timeout', timeoutMs: 30000, until: 'Retrying (1/3' },
        { label: 'second', timeoutMs: 30000, until: 'Retrying (2/3' },
        { label: 'third', timeoutMs: 30000, until: 'Retrying (3/3' },
        { label: 'limit', timeoutMs: 60000, until: screen => screen.includes('Retry limit reached: No response; timed out') && readRows().some(row => row.event === 'gave-up') },
      ],
    });
    const rows = readRows();
    ctx.recorder.event('retry-observation', { exitCode: run.exitCode, events: rows });
    const scheduled = rows.filter(row => row.event === 'scheduled');
    const attempts = scheduled.map(row => row.data?.attempt);
    const stopped = rows.filter(row => row.event === 'gave-up');
    if (run.exitCode !== 0 || JSON.stringify(attempts) !== '[1,2,3]' || stopped.length !== 1 || stopped[0]?.data?.cause !== 'No response; timed out') {
      return { ok: false, reason: 'retry events differ', diff: `attempts ${JSON.stringify(attempts)}, stopped ${JSON.stringify(stopped)}, exit ${run.exitCode}` };
    }
    return { ok: true };
  },
}];
