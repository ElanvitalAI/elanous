import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const name = 'existing merged PR evidence is answered without owner mail';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-7734CD09C24805E53BA4-REST-OPEN',
  title: 'Existing merged PR evidence is answered without owner mail',
  async run(ctx) {
    // The regression test enters the real REPL, checklist, tools and message store;
    // only the external model and gh are replaced in its isolated universe.
    const result = spawnSync(process.execPath, ['test', 'src/repl/persistent-investigation.test.ts', '--test-name-pattern', `^${name}$`], {
      cwd: repo, encoding: 'utf8', timeout: 120_000,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('persistent-investigation-regression', { status: result.status, signal: result.signal, output });
    if (result.error || result.signal || result.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return simWorldFailure('The merged PR evidence regression did not complete with one passing test and zero failures', result.error?.message ?? output.slice(-2000));
    }
    return { ok: true };
  },
}];
