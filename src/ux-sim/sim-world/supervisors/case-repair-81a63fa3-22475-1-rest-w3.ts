import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { runPrLand, type PrLandDeps } from '../../../cli/pr-cli.js';
import { planGit, planWinReceiptBatch, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { simWorldScenarios as previous } from '../land/win-receipt-plan-batch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Real repository, with a missing root tree injected at the git object boundary. */
export function batchFixture(root: string, failure: 'missing' | 'throw' = 'missing') {
  const repo = join(root, 'w3-repo');
  mkdirSync(join(repo, 'src/platform'), { recursive: true });
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@elanous.local', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
    if (r.status !== 0) throw Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q');
  writeFileSync(join(repo, 'src/platform/win-device.ts'), 'export const x = 1;\n');
  writeFileSync(join(repo, 'src/platform/win-device.test.ts'), '// test\n');
  git('add', '.'); git('commit', '-qm', 'first');
  const first = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'src/platform/another.ts'), 'export const y = 2;\n');
  git('add', '.'); git('commit', '-qm', 'second');
  const second = git('rev-parse', 'HEAD');
  const badTree = git('rev-parse', 'HEAD^{tree}');
  const pr = (number: number, head: string, files: string[]) => ({ number, head, files, state: 'MERGED', crossRepo: false }) as PrInfo;
  const prs = [pr(1, first, ['src/platform/win-device.ts']), pr(2, second, []), pr(3, first, ['src/platform/win-missing.ts'])];
  const policy = runnerPolicy();
  const device = planGit(repo, policy.git_buffer_bytes, () => policy.timeout_sec * 1000, () => {});
  const cat: typeof device.cat = (input, ...args) => {
    if (failure === 'throw' && input.split('\n').includes(badTree)) throw Error('repository read failed');
    return device.cat(input.split('\n').map(name => name === badTree ? 'f'.repeat(40) : name).join('\n'), ...args);
  };
  return planWinReceiptBatch(cat, prs, policy);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-81A63FA3-22475-1-REST-W3',
  title: 'Batch PR plans preserve failures and other results',
  async run(ctx) {
    const result = batchFixture(ctx.universeRoot);
    const valid = result.get(1), unreadable = result.get(2), unplannable = result.get(3);
    if (JSON.stringify(valid) !== JSON.stringify({ tests: ['src/platform/win-device.test.ts'], scenes: [] })) return simWorldFailure('valid plan lost', JSON.stringify(valid));
    if (JSON.stringify(unreadable) !== JSON.stringify({ reason: 'source' })) return simWorldFailure('unreadable tree reported as planned', JSON.stringify(unreadable));
    if (JSON.stringify(unplannable) !== JSON.stringify({ reason: 'uncovered:1' })) return simWorldFailure('unplannable PR reported as planned', JSON.stringify(unplannable));
    const prior = previous.find(scene => scene.id === 'WIN-RECEIPT-PLAN-BATCH');
    if (!prior) return simWorldFailure('previous scene missing', 'WIN-RECEIPT-PLAN-BATCH');
    const preserved = await prior.run(ctx);
    if (!preserved.ok) return preserved;
    ctx.recorder.event('batch-planning.results', { valid, unreadable, unplannable });
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-66102-PROOF',
  title: 'Batch failure isolation preserves earlier planning',
  async run(ctx) {
    const result = batchFixture(ctx.universeRoot, 'throw');
    if (JSON.stringify(result.get(1)) !== JSON.stringify({ tests: ['src/platform/win-device.test.ts'], scenes: [] })) return simWorldFailure('valid plan lost after shared read failure', JSON.stringify(result.get(1)));
    if (JSON.stringify(result.get(2)) !== JSON.stringify({ reason: 'source' })) return simWorldFailure('failed read reported as planned', JSON.stringify(result.get(2)));
    if (JSON.stringify(result.get(3)) !== JSON.stringify({ reason: 'uncovered:1' })) return simWorldFailure('uncovered PR reported as planned', JSON.stringify(result.get(3)));
    let status: 'FAILED' | 'ok EMPTY' = 'FAILED';
    const errors: string[] = [];
    let upserts = 0;
    const deps: PrLandDeps = {
      manager: {
        findPrForBranchOutcome: () => ({ status, url: null }),
        upsertPr: () => { upserts++; return { ok: true, url: 'https://github.com/example/repo/pull/1', reused: false }; },
      } as unknown as NonNullable<PrLandDeps['manager']>,
      currentBranch: () => 'feature/item', resolveBase: () => 'origin/main',
      run: (command, args) => ({ ok: true, out: command === 'git' && args[0] === 'remote' ? (args[1] === 'get-url' ? 'https://github.com/example/repo.git\n' : 'origin\n') : '' }),
      listUnfinishedRuns: () => [], queryRunningRuns: () => { throw new Error('observation unavailable'); }, listOpenPrs: () => [],
      runTypecheckGate: () => true, runIsolationGate: () => true, runMockModuleRestoreGate: () => true,
      runModelHardcodeGate: () => true, runDaemonPortGate: () => true, runPublicLeakGate: () => 0,
      runExportLeakCheck: () => ({ measured: true, hits: [] }), runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
      runAndroidGate: () => true, runIosGate: () => true, runPwaGate: () => true,
      out: { log: () => {}, error: line => errors.push(line) },
    };
    const failed = await runPrLand({ hold: true }, deps);
    if (failed !== 1 || upserts !== 0 || !errors.includes('✗ plan: repository read failed (FAILED). PR creation/merge planning cannot continue.')) return simWorldFailure('failed lookup did not stop planning', JSON.stringify({ failed, upserts, errors }));
    status = 'ok EMPTY';
    const recovered = await runPrLand({ hold: true }, deps);
    if (recovered !== 0 || Number(upserts) !== 1) return simWorldFailure('planning did not recover', JSON.stringify({ recovered, upserts }));
    const prior = previous.find(scene => scene.id === 'WIN-RECEIPT-PLAN-BATCH');
    if (!prior) return simWorldFailure('previous scene missing', 'WIN-RECEIPT-PLAN-BATCH');
    return prior.run(ctx);
  },
}];