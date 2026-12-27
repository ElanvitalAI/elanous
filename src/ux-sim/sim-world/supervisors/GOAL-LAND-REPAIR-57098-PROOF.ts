// Simulated landing receipts exercise the train; they do not establish a live pregate receipt.
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { changedRules } from '../../../../scripts/ratchets/changed-rules.js';
import { LandWorld } from '../../land-graph-world.js';
import type { SimWorldScenario } from '../types.js';

const BRANCH = 'fleet/main-red-2f3aac989e3f6e8023a8e1c6';
const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));
const HEAD = 'c1f44a73a9a89e53b3b7fa51ba51062ba6ef2077';
const SOURCE = 'src/graph-runner/runner.ts';
const RULE = '.rules/30-harness/testing-gates.md';

function atHead(path: string): string {
  const result = Bun.spawnSync(['git', 'show', `${HEAD}:${path}`], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(`Cannot read PR repair snapshot ${path}: ${result.stderr.toString()}`);
  return result.stdout.toString();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-57098-PROOF',
  title: 'PR 57098 rules review and same-head landing receipt',
  async run(ctx) {
    const fragment = changedRules.ruleReviewFragmentPath(BRANCH);
    const source = atHead(SOURCE);
    const review = atHead(fragment);
    const hash = `sha256:${createHash('sha256').update(source).digest('hex')}`;
    const changed = new Set([SOURCE, fragment]);
    const rules = [{ path: RULE, sources: [SOURCE] }];
    const hashes = new Map([[SOURCE, hash]]);
    const missing = changedRules.unreviewedRules(rules, changed, fragment, '', hashes);
    if (missing.length !== 1 || missing[0] !== `${fragment}: ${RULE}`) return { ok: false, diff: `Missing review: ${JSON.stringify(missing)}` };
    const reviewed = changedRules.unreviewedRules(rules, changed, fragment, review, hashes);
    if (reviewed.length !== 0) return { ok: false, diff: `PR review refused: ${JSON.stringify(reviewed)}` };
    const staleReview = changedRules.unreviewedRules(rules, changed, fragment, review, new Map([[SOURCE, `sha256:${'0'.repeat(64)}`]]));
    if (staleReview.length !== 1 || staleReview[0] !== `${fragment}: ${RULE}`) return { ok: false, diff: `Stale review: ${JSON.stringify(staleReview)}` };

    const world = new LandWorld(ctx.seed);
    try {
      const pr = world.add({ number: 57098, head: 'b'.repeat(40), receiptHead: 'a'.repeat(40), files: ['src/graph-runner/runner.ts'] });
      await world.tick();
      const stale = world.lastClass(pr.number);
      if (stale !== 'stale-head' || world.merges.size) return { ok: false, diff: `stale: ${stale}` };
      pr.receiptHead = pr.head;
      pr.focused = { pass: 0, fail: 1 };
      await world.tick();
      const red = world.lastClass(pr.number);
      if (red !== 'baseline-failing-focused' || world.merges.size) return { ok: false, diff: `red: ${red}` };
      pr.focused = { pass: 1, fail: 0 };
      world.hooks.landResult = () => ({ rc: 7, text: 'STOP merge rc=1' });
      await world.tick();
      const conflict = world.lastClass(pr.number);
      if (conflict !== 'merge-conflict' || world.merges.size) return { ok: false, diff: `conflict: ${conflict}` };
      delete world.hooks.landResult;
      pr.head = 'c'.repeat(40);
      await world.tick();
      if (world.lastClass(pr.number) !== 'stale-head' || world.merges.size) return { ok: false, diff: 'Old receipt accepted for the repaired head' };
      pr.receiptHead = pr.head;
      await world.tick();
      await world.tick();
      const merges = world.merges.get(pr.number);
      ctx.recorder.event('land.repair.57098', { stale, red, conflict, merges, violations: world.violations });
      return merges === 1 && world.violations.length === 0 ? { ok: true } : { ok: false, diff: JSON.stringify(world.ledger()) };
    } finally {
      world.dispose();
    }
  },
}];
