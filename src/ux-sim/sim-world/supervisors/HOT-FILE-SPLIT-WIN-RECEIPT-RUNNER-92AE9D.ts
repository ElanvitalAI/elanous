import { Transpiler } from 'bun';
import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runOnce, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { seedRunnerRepo } from '../land/win-receipt-auto-runner-repo.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'HOT-FILE-SPLIT-WIN-RECEIPT-RUNNER-92AE9D';

function structure() {
  const runner = Bun.resolveSync('../../../land-graph/win-receipt-runner.js', import.meta.dir);
  const modules = [runner, runner.replace(/\.ts$/, '-target.ts'), runner.replace(/\.ts$/, '-policy.ts')];
  const scanner = new Transpiler({ loader: 'ts' });
  const names = modules.map(file => basename(file, '.ts'));
  const rows = modules.map((file, index) => {
    const source = readFileSync(file, 'utf8');
    const imports = new Set(scanner.scanImports(source)
      .filter(i => i.path.startsWith('.')).map(i => basename(i.path).replace(/\.[jt]s$/, '')));
    const edges = names.filter(name => imports.has(name));
    return { module: names[index], lines: source.trimEnd().split('\n').length, edges };
  });
  // Every earlier layer must use all later layers, with no self or reverse edge.
  const acyclic = rows.every((row, index) => row.edges.every(edge => names.indexOf(edge) > index));
  return { rows, acyclic, connected: rows.every((row, index) => row.edges.length === rows.length - index - 1) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Windows runner waits for confirmed x64 without spending an attempt',
  async run(ctx) {
    const receipt = structure();
    ctx.recorder.event('runner-split', receipt);
    if (!receipt.acyclic || !receipt.connected) return simWorldFailure(JSON.stringify(receipt), 'runner-split');

    const root = ctx.universeRoot;
    const { repo, file, head } = seedRunnerRepo(root);
    const p = runnerPolicy();
    const pr: PrInfo = { number: ctx.seed, head, files: [file], labels: p.prl.x64_sensitive.labels,
      title: id, author: 'OP', base: 'main', draft: false, state: 'OPEN' };
    const now = () => ctx.seed;
    appendLedger(root, { pr: pr.number, head, at: new Date(now()).toISOString(), mode: 'live',
      event: 'decision', action: 'hold', why: 'win-real-machine-missing' });
    const store = winStore(root, () => null);
    const tags = [p.host_tag, 'role:' + p.host_role];
    const calls: string[] = [];
    const input: Parameters<typeof runOnce>[0] = {
      root, repo, store, now, open: () => [pr],
      hosts: () => [{ host: head, tags, roles: [], health: 'healthy', hq: false, paid: false, paidApproved: false }],
      remote: cmd => { calls.push(cmd); return { status: 0, stdout: 'shared_modules' }; },
    };
    const wait = await runOnce(input);
    const spent = existsSync(runnerJournal(root)) || calls.length > 0;
    ctx.recorder.event('unknown-arch', { reason: wait.reason, spent });
    if (wait.reason !== 'x64-wait' || spent) return simWorldFailure(JSON.stringify({ reason: wait.reason, spent }), 'x64-wait');

    tags.push('arch:x86_64');
    const retry = await runOnce(input);
    const observed = { reason: retry.reason, calls, receipts: store.show(pr.number).length };
    ctx.recorder.event('confirmed-x64', observed);
    if (retry.reason !== 'host-not-prepared:shared_modules' || calls.join() !== 'ssh' || observed.receipts) {
      return simWorldFailure(JSON.stringify(observed), 'x64-retry');
    }
    return { ok: true };
  },
}];
