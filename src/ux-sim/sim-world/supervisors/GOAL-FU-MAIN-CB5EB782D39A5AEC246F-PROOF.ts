import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { runLandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/land-graph-world.test.ts';
const name = 'seed 1126: every edge case matches · no invariant violation';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-CB5EB782D39A5AEC246F-PROOF',
  title: 'The reported land-world check runs and detects the old escalation expectation',
  async run(ctx) {
    const run = spawnSync('bun', ['test', file, '-t', name], { cwd: root, encoding: 'utf8', timeout: 60_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b1 pass\b/u.test(output) || !/\b0 fail\b/u.test(output)) {
      return simWorldFailure('The named land-world test did not run green', run.error?.message ?? output);
    }
    const world = await runLandWorld(1126);
    const incident = world.results.find(r => r.id === 'incident-owner-silent-escalates');
    const actual = incident?.actual;
    const stale = 'ladder branch-seat,TC,OP · after 0 · state escalated';
    const expected = 'ladder branch-seat,TC,RUN-DOCTOR · after 0 · state escalated';
    const staleRejected = actual !== stale;
    if (world.violations.length || !incident?.ok || actual !== expected || !staleRejected) {
      return simWorldFailure('Escalation output or old-expectation discrimination differs', JSON.stringify({ incident, violations: world.violations }));
    }
    ctx.recorder.event('land-world.recovery', { test: name, actual, staleRejected });
    return { ok: true };
  },
}];
