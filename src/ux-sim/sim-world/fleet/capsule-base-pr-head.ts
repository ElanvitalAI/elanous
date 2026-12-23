import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRepairTargetPolicy } from '../../../worker/capsule-repair-target.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'ELAN-CAPSULE-BASE-PR-HEAD';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A stopped PR repair preserves its merge commit for recovery',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const recovery = join(ctx.universeRoot, 'recovery');
    const remote = loadRepairTargetPolicy(workerFleetPolicyPath()).remote;
    const branch = 'fixture-pr';
    const git = (cwd: string, args: readonly string[]) =>
      execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const inRepo = (...args: string[]) => git(repo, args);
    mkdirSync(repo);
    inRepo('init', '-q', '-b', 'fixture-parent');
    inRepo('config', 'user.name', 'SimKit');
    inRepo('config', 'user.email', 'simkit@example.invalid');
    inRepo('config', 'commit.gpgsign', 'false');
    inRepo('commit', '--allow-empty', '-qm', 'Parent base');
    inRepo('checkout', '-qb', branch);
    for (let i = 0; i < 7; i++) inRepo('commit', '--allow-empty', '-qm', `Existing PR commit ${i + 1}`);
    const prHead = inRepo('rev-parse', 'HEAD');
    inRepo('checkout', '-q', 'fixture-parent');
    writeFileSync(join(repo, 'parent.txt'), 'Parent update\n');
    inRepo('add', 'parent.txt');
    inRepo('commit', '-qm', 'Parent update');
    const parentHead = inRepo('rev-parse', 'HEAD');
    inRepo('remote', 'add', remote, '.');
    git(ctx.universeRoot, ['clone', '-q', '--no-local', '--single-branch', '--branch', branch, repo, recovery]);

    let start = '';
    let merge = '';
    let repairCommit = '';
    let checkout = '';
    const event = (name: string, data: Record<string, unknown>) => ctx.recorder.event(CELL, { event: name, ...data });
    const driver = createChildHarnessFleetDriver({
      git,
      prHead: () => ({ branch, base: parentHead, head: prHead, state: 'OPEN', crossRepository: false }),
      rssBytes: () => null,
      start(_argv, cwd) {
        checkout = cwd;
        merge = git(cwd, ['rev-parse', 'HEAD']);
        start = merge;
        event('capsule-started', { head: start, prHead, parentHead });
        writeFileSync(join(cwd, 'repair.txt'), 'Repair recorded in the merge\n');
        git(cwd, ['add', 'repair.txt']);
        git(cwd, ['commit', '-qm', 'Repair on merge']);
        repairCommit = git(cwd, ['rev-parse', 'HEAD']);
        event('merge-created', { head: merge });
        let killed = false;
        const child = Object.assign(new EventEmitter(), {
          kill: () => {
            if (!killed) {
              killed = true;
              event('capsule-stopped', { head: repairCommit });
              child.emit('close', null);
            }
            return true;
          },
        });
        queueMicrotask(() => child.emit('spawn'));
        return child as unknown as ChildProcess;
      },
    }, { afterDone: null, salvagePushPolicy: null, rulesGatePolicy: null, stopGraceMs: 0 });
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const capsule = await driver.spawn({ goal: 'Repair the fixture PR', owner: 'sim', params: { repo, repairPr: 1 } }, policy, () => {});
    await driver.stop(capsule.ref, 'Simulated supervisor stop');
    const cleaned = await driver.cleanup!(capsule.ref, policy);
    const bundle = cleaned.salvaged.find(path => path.endsWith('.bundle'));
    if (existsSync(checkout) || !bundle || cleaned.salvaged.length !== 1) {
      return { ok: false, diff: JSON.stringify({ start, prHead, parentHead, cleaned }), reason: 'Expected one recovery bundle from the PR head and removal of the stopped capsule' };
    }
    git(recovery, ['bundle', 'verify', bundle]);
    git(recovery, ['fetch', '-q', bundle, 'HEAD']);
    const recoveredMerge = git(recovery, ['rev-list', '--parents', '-n', '1', merge]);
    const recoveredTip = git(recovery, ['rev-list', '--parents', '-n', '1', 'FETCH_HEAD']);
    event('merge-restored', { recovered: recoveredMerge, tip: recoveredTip });
    return recoveredMerge === `${merge} ${parentHead} ${prHead}` && recoveredTip === `${repairCommit} ${merge}`
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ recoveredMerge, recoveredTip }), reason: 'Expected the original merge commit and both of its parents' };
  },
}];
