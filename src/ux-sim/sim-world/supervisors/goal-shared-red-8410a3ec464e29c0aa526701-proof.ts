import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-8410A3EC464E29C0AA526701-PROOF',
  title: 'Release export failure check follows the current graph',
  async run(ctx) {
    const unrelated = join(ctx.universeRoot, 'unrelated-change.txt');
    writeFileSync(unrelated, 'unrelated pull request change\n');
    const result = spawnSync(process.execPath, [
      'test', 'scripts/release-loop/release-loop-graph-gate.test.ts',
      'scripts/release-loop/release-loop-graph.test.ts',
      '-t', 'public export check fails after gate and blocks prepare/publish',
    ], { cwd: repo, encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot } });
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.status !== 0 || !output.includes('2 pass') || !output.includes('0 fail')) {
      return simWorldFailure('release export failure checks did not pass', output);
    }
    if (readFileSync(unrelated, 'utf8') !== 'unrelated pull request change\n') {
      return simWorldFailure('unrelated change was altered', unrelated);
    }
    ctx.recorder.event('release-export-check', { status: result.status, checks: 2 });
    return { ok: true };
  },
}];
