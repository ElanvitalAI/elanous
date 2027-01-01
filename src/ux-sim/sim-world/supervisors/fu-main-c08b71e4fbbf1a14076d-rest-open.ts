import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const name = 'open side tab first PTY frame retains pre-TUI shell history across repaint and toggle';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-C08B71E4FBBF1A14076D-REST-OPEN',
  title: 'Pre-TUI shell history survives side tab repaint and toggle',
  async run(ctx) {
    // Run the shipped TUI in a real PTY through the existing regression scene.
    const result = spawnSync(process.execPath, ['test', 'src/tui/entry-sidetab-shell-history-pty.test.ts', '--test-name-pattern', `^${name}$`], {
      cwd: repo, encoding: 'utf8', timeout: 120_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('sidetab-shell-history-regression', { status: result.status, signal: result.signal, output });
    if (result.error || result.signal || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return simWorldFailure('The side tab shell history regression did not complete with one passing test and zero failures', result.error?.message ?? output.slice(-2000));
    }
    return { ok: true };
  },
}];
