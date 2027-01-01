import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-56215-PROOF',
  title: 'Model badge retries after a transient failure and respects the selected route',
  async run(ctx) {
    // Run the actual TUI integration fixtures in a separate process and isolated home.
    // They drive a failed resolver, an external input, and replay the resulting screen.
    const result = spawnSync(
      process.execPath,
      ['test', 'src/tui/entry.test.ts', '-t', 'model badge|late AgentOutput|ELN-SEAT-IDLE-QUEUE-STALL'],
      {
        cwd: root,
        env: { ...process.env, HOME: ctx.universeRoot, XDG_CONFIG_HOME: join(ctx.universeRoot, 'config') },
        encoding: 'utf8', timeout: 120000,
      },
    );
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const cases = [
      'execution model badge refreshes after the model changes during a turn',
      'model badge resolver failure does not loop renders and retries after an external input event',
      'selected route remains visible after the model badge resolver recovers',
      'late AgentOutput changes the settled child group from running to completed',
      'ELN-SEAT-IDLE-QUEUE-STALL — idle ∧ queued drains through the real input loop > a refused notice (already in the event ledger) does not strand the item behind it',
      'ELN-SEAT-IDLE-QUEUE-STALL — idle ∧ queued drains through the real input loop > a failed turn still lets the notice that arrived during it open next',
    ];
    ctx.recorder.event('model-badge.integration', { status: result.status, cases, output });
    if (result.status !== 0 || cases.some(name => !output.includes(`(pass) ${name}`))) {
      return simWorldFailure(output, `entry integration fixtures failed or did not run (status ${result.status})`);
    }
    return { ok: true };
  },
}];
