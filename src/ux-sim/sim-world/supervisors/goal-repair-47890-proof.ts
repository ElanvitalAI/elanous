import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Run the real nodePlace/workClaim fixture in its own process because it changes the config root.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-47890-PROOF',
  title: 'Hand and capsule exclude each other across dispatch and process loss',
  engines: ['legacy'],
  async run(ctx) {
    const file = fileURLToPath(new URL('../../../kit/work-pull/repair-cells.test.ts', import.meta.url));
    const result = spawnSync(process.execPath, ['test', file, '-t', 'capsule placement'], {
      env: { ...process.env, TMPDIR: ctx.universeRoot, NO_COLOR: '1' }, encoding: 'utf8', timeout: 60_000,
    });
    if (result.error) throw result.error;
    const log = result.stdout + result.stderr;
    if (result.status !== 0 || !['hand', 'capsule', 'refusal', 'timeout'].every(name =>
      log.split('\n').some(line => line.includes('(pass)') && line.includes(`capsule placement · ${name}`)))) {
      const failure = log.split('\n').find(line => line.includes('(fail)'));
      return simWorldFailure(`${failure ?? 'Missing capsule placement evidence'}\n${log.slice(-3000)}`);
    }
    return { ok: true };
  },
}];
