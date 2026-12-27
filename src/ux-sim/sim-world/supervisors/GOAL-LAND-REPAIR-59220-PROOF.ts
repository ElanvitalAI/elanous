// Git and recovery checks use the real checkout; landing receipts and review are simulated.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { LandWorld } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const file = 'src/ux-sim/sim-world/supervisors/GOAL-MACHINE-LIFECYCLE-RECOVER-TO-LIVE-PROOF.test.ts';
const mergedMain = '5abf6aafa47b97043e747b69d4f02313744ab69d';
const original = 'b3f7fe1e535afff2ac75e3e674384fbb800c0c97';
function assertions(source: string): string[] {
  const root = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'expect') {
      let outer: ts.Node = node;
      while (outer.parent && !ts.isStatement(outer.parent)) outer = outer.parent;
      found.push(outer.getText(root));
    }
    ts.forEachChild(node, visit);
  }
  visit(root);
  return found.sort();
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59220-PROOF',
  title: 'Recovery assertions survive the main merge and the repaired head reaches landing',
  async run(ctx) {
    const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8', timeout: 30000 });
    const head = git('rev-parse', 'HEAD');
    const main = git('merge-base', '--is-ancestor', mergedMain, 'HEAD');
    const pr = git('merge-base', '--is-ancestor', original, 'HEAD');
    const before = git('show', `${original}:${file}`);
    if (head.status !== 0 || main.status !== 0 || pr.status !== 0 || before.status !== 0)
      return simWorldFailure(JSON.stringify({ main: main.status, pr: pr.status, head: head.status, before: before.status }), 'Both histories must be ancestors of the repaired head');
    const oldAssertions = assertions(before.stdout), currentAssertions = assertions(readFileSync(file, 'utf8'));
    if (!oldAssertions.length || JSON.stringify(oldAssertions) !== JSON.stringify(currentAssertions))
      return simWorldFailure(JSON.stringify({ oldAssertions, currentAssertions }), 'Original recovery assertions must remain unchanged');
    const test = spawnSync('bun', ['test', file], { encoding: 'utf8', timeout: 60000 });
    if (test.status !== 0) return simWorldFailure(String(test.stderr || test.error), 'Recovery test must pass');
    const world = new LandWorld(ctx.seed);
    try {
      const commit = head.stdout.trim();
      const entry = world.add({ number: 59220, head: commit, receiptHead: original, files: [file], terra: { verdict: 'pass', securityFindings: [] } });
      await world.tick();
      if (world.lastClass(59220) !== 'stale-head' || world.merges.size !== 0)
        return simWorldFailure(JSON.stringify(world.ledger()), 'An old receipt must not land the repaired head');
      entry.receiptHead = commit;
      await world.tick();
      await world.tick();
      if (world.merges.get(59220) !== 1 || world.violations.length)
        return simWorldFailure(JSON.stringify(world.ledger()), 'A reviewed repaired head with a matching receipt must land exactly once');
      ctx.recorder.event('land.repair.59220', { head: commit, assertions: oldAssertions.length, merges: world.merges.get(59220) });
      return { ok: true };
    } finally { world.dispose(); }
  },
}];
