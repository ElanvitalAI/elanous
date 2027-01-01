import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const name = 'elanous pty list --all --include-test WAL visibility separate CLI process lists a fresh frame-less live registration before checkpoint';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-7C3755F4F0C20DF915F2-REST-OPEN',
  title: 'A separate CLI sees a fresh live PTY registration in the WAL',
  async run(ctx) {
    const result = spawnSync(process.execPath, [
      'test', 'test/cli/pty-list-wal-visibility.test.ts', '--test-name-pattern', `^${name}$`,
    ], { cwd: repo, encoding: 'utf8' });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('pty-list-wal-visibility-regression', {
      status: result.status, signal: result.signal, output,
    });
    if (result.error || result.signal || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return simWorldFailure('The PTY WAL visibility regression did not complete with one pass and zero failures', result.error?.message ?? output.slice(-2000));
    }
    return { ok: true };
  },
}];
