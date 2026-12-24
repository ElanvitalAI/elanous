import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { openWorkspaceStore } from '../../../worker/capsule-workspace-store.js';
import { sweepWorkspaceGc, workspaceGcPolicy } from '../../../worker/capsule-workspace-gc.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import { resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

function git(cwd: string, args: readonly string[]) {
  return execFileSync('git', ['-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-SALVAGE-PUSH-4-PROOF',
  title: 'Salvage survives child failure and the expired checkout sweep before the next driver',
  async run(ctx) {
    const universeRoot = realpathSync(ctx.universeRoot);
    const repo = join(universeRoot, 'source');
    const remote = join(universeRoot, 'remote.git');
    mkdirSync(repo, { recursive: true });
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['commit', '-q', '--allow-empty', '-m', 'Base']);
    git(repo, ['init', '--bare', '-q', '-b', 'main', remote]);
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const runtime = Object.keys(policy.runtimes).find(key => policy.runtimes[key]?.[1] === 'agent');
    ok(runtime, 'Agent runtime missing from fleet policy');
    const salvage = loadSalvagePushPolicy(workerFleetPolicyPath());
    git(repo, ['remote', 'add', salvage.remote, remote]);
    git(repo, ['push', '-q', salvage.remote, 'main']);
    const draft = pathToFileURL(join(remote, 'pull', '71')).href;
    const stateRoot = join(ctx.universeRoot, 'state');
    const workdir = resolveElanWorkdirContract({
      run: 'salvage-restart', universe: 'test', prodRoot: join(ctx.universeRoot, 'unused'),
      stateRoot, configDir: stateRoot, stateDirSource: 'explicit', runtimeRoot: process.cwd(),
      installed: false, installedEln: null, execPath: process.execPath, parentEnv: {},
      repo, worktreeRoot: policy.workspaceDir!, salvageRoot: policy.salvageDir!,
    }, loadElanWorkdirPolicy());
    const drafts: string[] = [];
    const children: ChildProcess[] = [];
    const starts: Array<{ argv: readonly string[]; cwd: string }> = [];
    const launch = async (now: Date, script: string) => {
      const driver = createChildHarnessFleetDriver({
        git,
        start(argv, cwd) {
          starts.push({ argv: [...argv], cwd });
          const child = spawn(process.execPath, ['-e', script], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
          children.push(child);
          return child;
        },
        rssBytes: () => null,
        prExists: () => true,
        openDraftPr(_cwd, { head }) {
          drafts.push(head);
          return draft;
        },
      }, {
        // The synthetic repository has its own history, not the caller's dispatched universe.
        env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined },
        now: () => now, afterDone: null, rulesGatePolicy: null, shipToHqPolicy: null, salvagePushPolicy: salvage,
      });
      const { ref } = await driver.spawn({
        owner: 'sim', budget: JSON.stringify({ turns: 1 }), goal: 'Preserve partial work', params: { repo, runtime, workdir },
      }, policy, () => {});
      const cleanup = await driver.cleanup!(ref, policy);
      deepStrictEqual(cleanup.left, []);
      equal(await driver.rss!(ref), null);
      return { ref, cleanup, end: driver.end(ref)!, checkout: join(repo, policy.workspaceDir!, ref) };
    };

    const failed = await launch(new Date(), `
      await Bun.write('staged.txt', 'indexed');
      if (Bun.spawnSync(['git', 'add', 'staged.txt']).exitCode !== 0) process.exit(1);
      await Bun.write('untracked.txt', 'pending');
      process.exit(17);
    `);
    const firstStart = starts[0];
    ok(firstStart?.cwd === failed.checkout && firstStart.argv.some(arg => arg.includes('Preserve partial work')),
      `Child driver should launch goal "Preserve partial work" in ${failed.checkout}; expected that goal and cwd, observed ${JSON.stringify(firstStart ?? null)}.`);
    deepStrictEqual(children.map(child => child.exitCode), [17]);
    equal(failed.end.state, 'budget');
    ok(failed.end.reason.includes('last exit 17'));
    ok(failed.end.reply.includes(draft));
    deepStrictEqual(failed.cleanup.kept?.map(k => k.path), [failed.checkout]);
    const dir = join(repo, policy.salvageDir!, failed.ref);
    const marker = JSON.parse(readFileSync(join(dir, 'autopsy.json'), 'utf8'));
    equal(marker.worktree, failed.checkout);
    ctx.recorder.event('salvage.exit', { exit: children[0]!.exitCode, state: failed.end.state, retained: existsSync(failed.checkout) });

    // The workspace ledger survives the driver; scheduled GC owns the expiry sweep.
    const expired = new Date(Date.parse(marker.keptAt) + marker.maxAgeH * 3_600_000 + 1);
    const store = openWorkspaceStore(stateRoot);
    try {
      const workspaceRows = store.port.rows();
      ok(workspaceRows.some(row => row.path === failed.checkout && row.kind === 'autopsy'),
        `Expected an autopsy workspace for ${failed.checkout}; observed ${JSON.stringify(workspaceRows)}.`);
      const result = sweepWorkspaceGc(store.port, workspaceGcPolicy(stateRoot), expired.getTime());
      equal(result.refusals, 0);
      ok(!store.port.rows().some(row => row.path === failed.checkout));
    } finally { store.close(); }
    const next = await launch(expired, `
      console.log(JSON.stringify({ sessionId: 'next', reply: 'CHILD_HARNESS_END done PR #72 sha 0123456789abcdef receipt artifacts/receipt.json' }));
    `);
    deepStrictEqual(children.map(child => child.exitCode), [17, 0]);
    equal(next.end.state, 'done', next.end.reason);
    deepStrictEqual(next.cleanup.removed, [next.checkout]);
    equal(existsSync(failed.checkout), false);
    ok(existsSync(join(dir, 'autopsy-swept.json')));
    deepStrictEqual(git(repo, ['worktree', 'list', '--porcelain']).split('\n').filter(s => s.startsWith('worktree ')), [`worktree ${repo}`]);

    const branch = salvage.branchPrefix + failed.ref;
    deepStrictEqual(drafts, [branch]);
    const head = git(remote, ['rev-parse', 'refs/heads/' + branch]);
    const common = { id: failed.ref, remote: salvage.remote, branch, head };
    const rows = readFileSync(join(dir, 'salvage.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    deepStrictEqual(rows, [
      { ...common, stage: 'push', pushed: true },
      { ...common, stage: 'draft', prUrl: draft },
    ]);
    equal(git(remote, ['show', head + ':staged.txt']), 'indexed');
    equal(git(remote, ['show', head + ':untracked.txt']), 'pending');
    const recovered = git(remote, ['ls-tree', '--name-only', head]).split('\n');
    ctx.recorder.event('salvage.restart', { swept: !existsSync(failed.checkout), drafts: drafts.length, recovered });
    return { ok: true };
  },
}];
