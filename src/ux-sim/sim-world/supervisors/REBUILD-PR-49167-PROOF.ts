// Rebuild of PR #49167: exercise the shipped routing and pre-rebase planner.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { landedDiff, preRebasePlan } from '../../../land-graph/pre-rebase.js';
import { loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-49167-PROOF',
  title: 'Smart merge supervision and pre-rebase repair route to RECOVERY',
  async run({ universeRoot }) {
    const graph = Bun.YAML.parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/land/smart-merge.yaml'), 'utf8')) as any;
    const policy = loadSmartMergeGraphPolicy();
    assert.equal(graph.supervisors.find((s: any) => s.role === 'primary').ref, 'loop:run-doctor@1');
    assert.equal(policy.card.ownerFallback, 'RECOVERY');
    assert.equal(policy.lesson.agent, 'run-doctor');
    assert.equal(policy.intent.from, 'loop:run-doctor@1');
    assert.equal(policy.owner.fallback, 'loop:run-doctor@1');
    const at = new Date().toISOString();
    landedDiff(universeRoot, { pr: 1, at, files: ['shared.ts'], synthetic: true });
    const pr = (number: number, files: string[], more = {}) => ({ number, head: String(number).repeat(40), headRef: `pr/${number}`, base: 'main', draft: false, files, ...more }) as PrInfo;
    const plan = preRebasePlan(universeRoot, [pr(2, ['shared.ts']), pr(3, ['other.ts']), pr(4, ['shared.ts'], { draft: true })], [], 0, true);
    assert.deepEqual([...plan.pending.keys()], [2]);
    assert.equal(plan.pending.get(2)?.source, 1);
    assert.ok(plan.cap > 0);
    return { ok: true };
  },
}];
