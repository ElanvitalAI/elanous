// LAND-REPAIR-66331 verifies the repaired union unit dispatch through the real resolver.
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { unionUnitHandler } from '../../../graph-runner/runner/union-unit.js';
import { resolveGraphUnit } from '../../../self-implement/graph-unit-resolver.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-62960-PRESENT-BEHAVIOR',
  title: 'Union unit dispatch resolves known ways and refuses unsupported calls',
  async run(ctx) {
    const caller = join(ctx.universeRoot, 'caller.yaml');
    const resolved = resolveGraphUnit('union:group-chat@^1', caller);
    const expectedGraphId = ['union', 'unit', 'group', 'chat'].join('-');
    if (resolved.template.graphId !== expectedGraphId) {
      return simWorldFailure(`Expected ${expectedGraphId}; observed ${resolved.template.graphId}`);
    }
    for (const bad of ['union:unknown@^1', 'union:group-chat@^2']) {
      let observed = 'no error';
      try { resolveGraphUnit(bad, caller); }
      catch (error) { observed = error instanceof Error ? error.message : String(error); }
      const expected = `union unit refused: ${bad} — expected a known way at @^1`;
      if (observed !== expected) {
        return simWorldFailure(`Expected ${expected}; observed ${observed}`);
      }
    }
    const state = await runGraph(resolved.path, { quiet: true, deps: { root: ctx.universeRoot, inProcessHandlers: { 'union-unit': unionUnitHandler } } });
    if (state.path.at(-1) !== 'failed') {
      return simWorldFailure(`Expected union unit without host port to fail closed; observed ${state.path.join(' -> ')}`);
    }
    const root = resolve(import.meta.dir, '../../../..');
    const mainUnit = ['verb', 'research'].join('-');
    const research = resolveGraphUnit(`${mainUnit}@^1`, join(root, 'graphs', 'implement-loop.yaml'));
    if (research.template.graphId !== mainUnit) {
      return simWorldFailure(`Expected ${mainUnit}; observed ${research.template.graphId}`);
    }
    const test = Bun.spawnSync([process.execPath, 'test', 'src/self-implement/graph-unit-resolver.test.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    if (test.exitCode !== 0) {
      const output = test.stdout.toString() + test.stderr.toString();
      return simWorldFailure(`Expected focused union tests to pass; exit ${test.exitCode}: ${output}`);
    }
    ctx.recorder.event('union-resolution.verified', { graphId: resolved.template.graphId, unitPath: state.path, testExit: test.exitCode });
    return { ok: true };
  },
}];
