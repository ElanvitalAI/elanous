import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queueReviewedPrRebuild } from '../../../cli/land-graph-cli.js';
import { queuePrRebuild } from '../../../autopilot/runner.js';
import { listHarnessQueue } from '../../../harness/harness-queue.js';
import { appendRepairRow, loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48142', title: 'Legacy findings and changed review reach rebuild queue',
  async run(ctx) {
    const root = ctx.universeRoot;
    const reviewDir = join(root, 'review-results');
    mkdirSync(reviewDir, { recursive: true });
    const target = { repo: 'fixture/rebuild', cwd: root };
    const policy = { base: 'main', seat: 'OP' };
    const opts = { onBase: (paths: readonly string[]) => paths };
    const head = 'a'.repeat(40), newer = 'b'.repeat(40);
    const long = 'long finding ' + 'detail '.repeat(24) + 'END';
    const other = 'another complete finding';
    const longObject = 'object finding ' + 'context '.repeat(20) + 'END';
    const review = (n: number, h: string, mustFix: unknown[]) => writeFileSync(join(reviewDir, `pr-${n}-${h.slice(0, 12)}.json`), JSON.stringify({ reviewed: true, verdict: 'fail', headCommit: h, model: resourceFacts().review.primary, respondedModel: resourceFacts().review.primary, securityFindings: [], mustFix }));
    const pr = (number: number, h: string) => ({ number, head: h, files: ['src/example.ts'] });
    const goal = (id: string) => listHarnessQueue({ root }).find(row => row.id === id)?.input ?? '<missing>';
    const errors: string[] = [];
    const check = (part: string, expected: string, actual: string, ok: boolean) => { if (!ok) errors.push(`${part}: expected ${JSON.stringify(expected.slice(0, 50))} (length ${expected.length}), observed ${JSON.stringify(actual.slice(0, 50))} (length ${actual.length})`); };
    review(1, head, [long, { text: longObject }, other]);
    const first = await queueReviewedPrRebuild(reviewDir, pr(1, head), target, policy, root, opts);
    const firstGoal = goal(first.id);
    check('C1-long', long, firstGoal, firstGoal.includes(long));
    check('E1-multiple', `${long} | ${longObject} | ${other}`, firstGoal, firstGoal.includes(long) && firstGoal.includes(longObject) && firstGoal.includes(other));
    review(2, head, []);
    const empty = await queueReviewedPrRebuild(reviewDir, pr(2, head), target, policy, root, opts);
    check('E1-none', 'no findings section', goal(empty.id), !goal(empty.id).includes('Original head open core must-fix findings'));
    await queuePrRebuild(pr(3, head), target, policy, root, opts);
    review(3, newer, [other]);
    const changed = await queueReviewedPrRebuild(reviewDir, pr(3, newer), target, policy, root, opts);
    check('C1-current-head', `${newer} | ${other}`, goal(changed.id), goal(changed.id).includes(newer) && goal(changed.id).includes(other));
    await queuePrRebuild(pr(4, head), target, policy, root, opts);
    review(4, head, [other]);
    const findings = await queueReviewedPrRebuild(reviewDir, pr(4, head), target, policy, root, opts);
    check('E1-current-findings', other, goal(findings.id), goal(findings.id).includes(other));
    const now = new Date('2026-12-12T00:00:00Z');
    const tickPr: PrInfo = { ...pr(5, head), state: 'OPEN', base: 'main', draft: false, title: 'PENDING', body: '칸: PENDING', author: 'fixture' };
    appendRepairRow(root, { at: now.toISOString(), pr: 5, head, synthetic: true, result: 'needs-rebuild', why: 'repair budget exhausted' });
    await queuePrRebuild(pr(5, head), target, policy, root, opts);
    review(5, head, [long, other]);
    const repairPolicy = loadRepairPolicy();
    if (!repairPolicy) return { ok: false, reason: 'U1: expected repair policy, observed none', diff: 'repair policy was unavailable' };
    const result = await repairRun({ stateRoot: root, now, prs: [tickPr], policy: repairPolicy, synthetic: true, incident: null, behind: () => null, repair: () => { throw new Error('unexpected repair'); }, post: () => {}, rebuild: { base: 'main', landed: () => [], knownCells: () => ['PENDING'], close: () => true, launch: p => queueReviewedPrRebuild(reviewDir, p, target, policy, root, opts) } });
    const tickGoal = listHarnessQueue({ root }).find(row => row.input.includes('PR #5') && row.input.includes(long))?.input ?? '<missing>';
    check('U1-tick', `queued | ${long} | ${other}`, `${JSON.stringify(result.rebuildActions)} | ${tickGoal}`, result.rebuildActions.some(a => a.pr === 5 && a.action === 'queued') && tickGoal.includes(long) && tickGoal.includes(other));
    return errors.length ? { ok: false, reason: errors.join('\u2028'), diff: errors.join('\u2028') } : { ok: true };
  },
}];
