import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { landHome } from '../../../land-graph/land-graph.js';
import { planGit, planWinReceipt, planWinReceiptBatch, runMerged, runOnce, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import type { Host } from '../../../land-graph/win-receipt-runner-target.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { simWorldScenarios as priorBatchScenes } from '../land/promise-kept-win-receipt-plan-batch.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-81A63FA3-22475-1-REST-W2',
  title: 'Batch measurement invalidates cached plans under existing rules and matches per-PR planner',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'w2-repo');
    const stateRoot = join(ctx.universeRoot, 'w2-state');
    const put = (file: string, text: string) => {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), text);
    };
    const gitExec = (...args: string[]) => {
      const result = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@elanous.local', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
      if (result.status !== 0) throw Error(`git ${args[0]}: ${result.stderr}`);
      return result.stdout.trim();
    };

    const changed = 'src/platform/win-device.ts';
    const testFile = 'src/platform/win-device.test.ts';
    put(changed, 'export const device = 1;\n');
    put(testFile, 'test("device", () => {});\n');
    gitExec('init', '-q');
    gitExec('add', '.');
    gitExec('commit', '-q', '-m', 'initial pr head');
    const head1 = gitExec('rev-parse', 'HEAD');

    const pr1: PrInfo = { number: 101, head: head1, files: [changed], state: 'OPEN', crossRepo: false } as PrInfo;
    const store = winStore(stateRoot, () => head1);
    const policy = runnerPolicy();
    mkdirSync(landHome(stateRoot), { recursive: true });
    writeFileSync(join(landHome(stateRoot), 'ledger.jsonl'), JSON.stringify({
      at: new Date().toISOString(),
      event: 'decision',
      why: 'win-real-machine-missing',
      mode: 'live',
      pr: pr1.number,
      head: head1,
    }) + '\n');
    const fakeHost: Host = {
      host: 'win-sim-host',
      health: 'healthy',
      tags: ['role:' + policy.host_role, policy.host_tag],
      roles: [policy.host_role as Host['roles'][number]],
      hq: false,
      paid: false,
      paidApproved: false,
      registryHealth: 'ready',
    };

    ctx.recorder.step('seed-cached-plan-via-per-pr-planner');
    await runOnce({
      root: stateRoot,
      repo,
      store,
      open: () => [pr1],
      hosts: () => [fakeHost],
      remote: () => ({ status: 1, stdout: '' }),
    });
    const cachePath = join(stateRoot, 'cache', 'win-plans.json');
    if (!existsSync(cachePath)) return fail('cache-not-written', 'expected cache/win-plans.json after per-PR runOnce');
    const cachedRaw = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, { tests?: string[]; scenes?: unknown[] }>;
    const cachedEntries = Object.values(cachedRaw);
    if (!cachedEntries.some(entry => entry.tests?.includes(testFile))) {
      return fail('cached-plan-missing-test', `expected cached plan for ${testFile}, got ${JSON.stringify(cachedRaw)}`);
    }

    // Invalidate under existing rules: new commit head2 removes the paired test and covers the file via a world scene instead.
    const world = policy.scene_worlds[0]!;
    const sceneModule = `src/ux-sim/sim-world/${world}/w2-replan.ts`;
    const packFile = `src/ux-sim/worlds/packs/${world}/W2-REPLAN.yaml`;
    gitExec('rm', '-q', testFile);
    put(sceneModule, "import { device } from '../../../platform/win-device.js';\nexport const seen = device;\n");
    put(packFile, `schema: 1\nworld: ${world}\nscenarios:\n  - id: W2-REPLAN\n    module: ${sceneModule}\n`);
    gitExec('add', '.');
    gitExec('commit', '-q', '-m', 'invalidate cached plan with scene coverage');
    const head2 = gitExec('rev-parse', 'HEAD');

    // Second PR with uncovered change to verify batch outcome distinction at the real runMerged door.
    const uncoveredFile = 'src/platform/win-uncovered.ts';
    put(uncoveredFile, 'export const uncovered = true;\n');
    gitExec('add', uncoveredFile);
    gitExec('commit', '-q', '-m', 'uncovered change');
    const head3 = gitExec('rev-parse', 'HEAD');

    const pr2: PrInfo = { number: 101, head: head2, files: [changed], state: 'MERGED', crossRepo: false } as PrInfo;
    const pr3: PrInfo = { number: 102, head: head3, files: [uncoveredFile], state: 'MERGED', crossRepo: false } as PrInfo;

    ctx.recorder.step('compare-batch-vs-per-pr-after-invalidation');
    const source = planGit(repo, policy.git_buffer_bytes, () => 60_000, () => undefined); // source: 내부 문서 `SIMKIT`
    const perPrPlan = planWinReceipt(source.git, source.cat, pr2, policy);
    const batchPlans = planWinReceiptBatch(source.cat, [pr2, pr3], policy);
    const batchPlan = batchPlans.get(pr2.number);

    if (JSON.stringify(batchPlan) !== JSON.stringify(perPrPlan)) {
      return fail('batch-plan-mismatch', `batch=${JSON.stringify(batchPlan)} perPr=${JSON.stringify(perPrPlan)}`);
    }
    if ('reason' in perPrPlan || perPrPlan.tests.length !== 0 || perPrPlan.scenes[0]?.ref !== `${world}/W2-REPLAN`) {
      return fail('unexpected-replanned-shape', JSON.stringify(perPrPlan));
    }

    const mergedResults = await runMerged({ root: stateRoot, repo, store, open: () => [], hosts: () => [] }, [pr2, pr3]);
    const r2 = mergedResults.find(r => r.pr === pr2.number);
    const r3 = mergedResults.find(r => r.pr === pr3.number);
    ctx.recorder.event('case-repair.w2', { batchPlan, r2Reason: r2?.reason, r3Reason: r3?.reason });
    if (r2?.reason !== 'no-host') return fail('replanned-pr-wrong-outcome', JSON.stringify(r2));
    if (r3?.reason !== 'uncovered:1') return fail('uncovered-pr-wrong-outcome', JSON.stringify(r3));

    ctx.recorder.step('preserve-delivered-piece-e1');
    const prior = priorBatchScenes.find(scene => scene.id === 'PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH');
    if (!prior) return fail('delivered-piece-missing', 'PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH');
    const preserved = await prior.run(ctx);
    if (!preserved.ok) return preserved;

    return { ok: true };
  },
}];