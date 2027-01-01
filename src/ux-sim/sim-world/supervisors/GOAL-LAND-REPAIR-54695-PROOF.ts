import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findGraphRun, lookupGraphRuns } from '../../../graph-runner/runner.js';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-54695-PROOF',
  title: 'Repaired PR #54695 review fragment, resume lookup, merge cleanliness, and same-head landing decision',
  async run(ctx) {
    // C1: work-item review fragment matches current src/graph-runner/runner.ts hash and graph-cli uses lookupGraphRuns
    const runnerBytes = readFileSync('src/graph-runner/runner.ts');
    const runnerSha = createHash('sha256').update(runnerBytes).digest('hex');
    const reviewFragment = readFileSync('.rules/reviews/capsule%2Fe59ee499-072.md', 'utf8');
    assert.ok(reviewFragment.includes(`src/graph-runner/runner.ts@sha256:${runnerSha}`), 'review fragment hash mismatch');

    const graphCli = readFileSync('src/graph-runner/graph-cli.ts', 'utf8');
    assert.ok(graphCli.includes('lookupGraphRuns(root, { runId: opts.resume })'));
    assert.ok(!graphCli.includes('findGraphRuns('));

    const runsRoot = join(ctx.universeRoot, 'graph-runs-check');
    const graphNames = [1, 2].map(index => `sim-graph-${index}`);
    for (const name of graphNames) {
      const dir = join(runsRoot, 'graph-runs', name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'run-1.json'), JSON.stringify({
        graphId: name, runId: 'run-1', status: 'done', startedAt: '2026-12-28T00:00:00Z',
        path: [], nodes: [], executed: 0, dryRun: false,
      }));
    }
    const direct = findGraphRun(graphNames[0]!, 'run-1', runsRoot);
    assert.equal(direct?.graphId, graphNames[0]);
    assert.equal(direct?.runId, 'run-1');
    assert.equal(lookupGraphRuns(runsRoot, { runId: 'run-1' }).runs.length, 2);
    assert.equal(lookupGraphRuns(runsRoot, { graphId: graphNames[0]! }).runs.length, 1);

    // E1: merged head has no conflict markers against origin/main
    const headProc = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(headProc.exitCode, 0, headProc.stderr.toString());
    const head = headProc.stdout.toString().trim();
    assert.match(head, /^[0-9a-f]{40}$/);
    const oldHead = '00ff11158a6dba165f888ef84b6b7eb1fe348733';

    const baseProc = Bun.spawnSync(['git', 'merge-base', head, 'origin/main'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(baseProc.exitCode, 0, baseProc.stderr.toString());
    const mergeProc = Bun.spawnSync(['git', 'merge-tree', baseProc.stdout.toString().trim(), head, 'origin/main'], { stdout: 'pipe', stderr: 'pipe' });
    assert.equal(mergeProc.exitCode, 0, mergeProc.stderr.toString());
    assert.ok(!mergeProc.stdout.toString().includes('<<<<<<< '), 'merge with origin/main has conflict markers');

    // E1 + U1: land tick gates on conflict/red/stale/missing and admits green same-head receipt
    const pr: PrInfo = {
      number: 54695,
      head,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'graph-runner: lookup named runs directly',
      author: 'fixture',
      files: ['src/graph-runner/runner.ts', 'src/graph-runner/graph-cli.ts'],
    };
    const receipt: Receipt = {
      head,
      dir: ctx.universeRoot,
      rawDir: ctx.universeRoot,
      host: 'fixture',
      focused: ['src/graph-runner/graph-runs-cli.test.ts', 'src/graph-runner/runner/state-store.test.ts'],
      focusedExit: 0,
    };
    const cases: Array<{ name: string; receipt: Receipt | null; older: string | null; action: 'wait' | 'refuse' | 'land'; cls?: string }> = [
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receipt: { ...receipt, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', receipt, older: null, action: 'land', cls: undefined },
    ];

    const policy = loadReviewHoldPolicy();
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const tick = await tickLand({
        stateRoot: join(ctx.universeRoot, row.name),
        now: () => new Date('2026-12-28T00:00:00Z'),
        mode: 'live',
        dry: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => {
          reads.push([number, wanted]);
          return row.receipt?.head === wanted ? row.receipt : null;
        },
        olderReceiptHead: () => row.older,
        focused: () => ({ pass: 41, fail: 0 }),
        security: () => [],
        reviewHold: current => reviewAdmission({
          pr: current.number,
          head: current.head,
          title: current.title,
          labels: [],
          files: pr.files,
          landHold: null,
          pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 0, scanned: false },
          waivers: [],
          reviews: [{ head, verdict: 'pass', reviewer: 'fixture', must: 0, security: 0, at: '2026-12-28T00:00:00Z' }],
          carries: () => ({ same: false, unmeasured: false, reason: 'new head' }),
        }, policy),
        land: async () => { throw new Error('Dry simulation must not land'); },
        post: () => {},
        record: () => {},
      });
      assert.equal(tick.error, undefined);
      assert.ok(reads.some(([number, wanted]) => number === 54695 && wanted === head));
      const decision = tick.decisions.find(candidate => candidate.pr === 54695);
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
      ctx.recorder.event('land.repair.54695', { case: row.name, action: decision?.action, cls: decision?.cls ?? null });
    }
    return { ok: true };
  },
}];
