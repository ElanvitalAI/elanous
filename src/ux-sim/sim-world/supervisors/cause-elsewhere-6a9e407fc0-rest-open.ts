// Exercise the existing send-head fixture users in one isolated SimKit universe.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as mainScene } from '../land/GATE-KNOWS-TODAYS-MAIN.js';
import { simWorldScenarios as releaseScene } from './pregate-of-the-cut-measures.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-6A9E407FC0-REST-OPEN',
  title: 'Existing pregate send-head uses remain intact',
  async run(ctx) {
    const main = await mainScene[0]!.run(ctx);
    if (main.ok !== true) return simWorldFailure('the existing main-of-now tests failed', JSON.stringify(main));
    const release = await releaseScene[0]!.run(ctx);
    if (release.ok !== true) return simWorldFailure('the existing release launcher scene failed', JSON.stringify(release));
    // The release graph's own test is another caller of the Python fixture.
    const graph = spawnSync('bun', ['test', 'src/release-loop/release-graph-exec.test.ts', '-t', 'spot release worker sends a missing branch and rejects a different release commit'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    if (graph.status !== 0 || !/\b1 pass\b/.test(graph.stderr) || !/\b0 fail\b/.test(graph.stderr))
      return simWorldFailure('the release graph test failed', `${graph.error ?? ''}${graph.stderr}`);
    ctx.recorder.event('send-head-users', { main: 'passed', release: 'passed', graph: 'passed' });
    return { ok: true };
  },
}];
