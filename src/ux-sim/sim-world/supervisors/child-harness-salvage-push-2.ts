import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

function git(cwd: string, args: readonly string[]) {
  return execFileSync('git', ['-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-SALVAGE-PUSH-2-PROOF',
  title: 'A restarted harness can distinguish a pushed branch from an opened draft',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'source');
    const remote = join(ctx.universeRoot, 'remote.git');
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
    const read = (id: string) => readFileSync(join(repo, policy.salvageDir!, id, 'salvage.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const prior = new Map<string, unknown[]>();
    for (const outcome of ['draft-failed', 'push-failed', 'opened']) {
      const children: ChildProcess[] = [];
      let beforeDraft: unknown[] | undefined;
      const driver = createChildHarnessFleetDriver({
        git(cwd, args) {
          if (args.includes('push') && outcome === 'push-failed') throw new Error('Rejected ref');
          return git(cwd, args);
        },
        start(_argv, cwd) {
          const child = spawn(process.execPath, ['-e', `
            await Bun.write('work.txt', ${JSON.stringify(outcome)});
            console.log(JSON.stringify({sessionId:'trial', reply:'CHILD_HARNESS_END done staged locally'}));
          `], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
          children.push(child);
          return child;
        },
        rssBytes: () => null,
        prExists: () => false,
        openDraftPr(_cwd, { head }) {
          beforeDraft = read(head.slice(salvage.branchPrefix.length));
          if (outcome === 'draft-failed') throw new Error('Draft refused');
          return draft;
        },
      }, { afterDone: null, rulesGatePolicy: null, shipToHqPolicy: null, salvagePushPolicy: salvage });
      const { ref: id } = await driver.spawn({ owner: 'sim', budget: JSON.stringify({ turns: 1 }), goal: outcome, params: { repo, runtime } }, policy, () => {});
      const cleaned = await driver.cleanup!(id, policy);
      const end = driver.end(id)!;
      ok(children.length > 0 && children.every(child => child.exitCode === 0), end.reason);
      const branch = salvage.branchPrefix + id;
      const tip = git(remote, ['for-each-ref', '--format=%(objectname)', 'refs/heads/' + branch]);
      const checkout = join(repo, policy.workspaceDir!, id);
      const head = outcome === 'push-failed' ? git(checkout, ['rev-parse', 'HEAD']) : tip;
      const common = { id, remote: salvage.remote, branch, head };
      const push = { ...common, stage: 'push', pushed: outcome !== 'push-failed' };
      const expected: unknown[] = [push];
      if (outcome === 'push-failed') {
        expected.unshift({ ...common, stage: 'autopsy', pushed: false, reason: 'Rejected ref' });
        equal(tip, '');
        equal(beforeDraft, undefined);
        ok(end.reason.includes('salvage push failed: Rejected ref'));
      } else {
        deepStrictEqual(beforeDraft, [push]);
        equal(git(remote, ['show', tip + ':work.txt']), outcome);
        expected.push({ ...common, stage: 'draft', prUrl: outcome === 'opened' ? draft : null });
        if (outcome === 'draft-failed') {
          expected.splice(1, 0, { ...common, stage: 'autopsy', pushed: true, reason: 'Draft refused' });
          ok(end.reason.includes(`${salvage.remote}/${branch} · draft PR failed: Draft refused`));
          ok(!end.reply.includes('null'));
        } else ok(end.reply.includes(draft));
      }
      equal(end.state, outcome === 'opened' ? 'done' : 'blocked');
      equal(existsSync(checkout), outcome !== 'opened');
      equal(cleaned.left.length, 0);
      if (outcome !== 'opened') ok(existsSync(join(repo, policy.salvageDir!, id, 'autopsy.json')));
      prior.set(id, expected);
      // Each iteration starts a fresh driver. Re-read all previous capsules from disk.
      for (const [ref, rows] of prior) deepStrictEqual(read(ref), rows);
      ctx.recorder.event('salvage.receipts', { outcome, rows: read(id).length });
    }
    return { ok: true };
  },
}];
