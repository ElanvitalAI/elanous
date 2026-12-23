import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

function git(cwd: string, args: string[]) {
  return execFileSync('git', ['-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-SALVAGE-PUSH-1',
  title: 'Salvage push seeds cover both exit axes',
  async run(ctx) {
    const pack = parse(readFileSync(new URL('../../worlds/packs/fleet/child-harness-salvage-push.yaml', import.meta.url), 'utf8'));
    ok(Array.isArray(pack.seeds) && pack.seeds.length >= 3);
    const cases = [
      ['done-needs-artifact-push-ok', 'DONE-NEEDS-ARTIFACT', 'push-success', 'draft-pr', 'done', true, 'removed', false],
      ['done-needs-artifact-push-fail', 'DONE-NEEDS-ARTIFACT', 'failed-push-handoff', 'autopsy-worktree', 'blocked', false, 'kept', true],
      ['toolcap-push-ok', 'TOOLCAP', 'push-success', 'draft-pr-continue', 'budget', true, 'kept', false],
      ['toolcap-push-fail', 'TOOLCAP', 'failed-push-handoff', 'autopsy-worktree', 'budget', false, 'kept', true],
    ] as const;
    const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
    const salvage = loadSalvagePushPolicy(workerFleetPolicyPath());
    for (const [id, axis, outcome, handoff, state, pushed, worktree, pushFails] of cases) {
      const matches = pack.seeds.filter((seed: { id: string }) => seed.id === id);
      equal(matches.length, 1);
      const seed = matches[0];
      deepStrictEqual([seed.axis, seed.outcome, seed.handoff, seed.expectedState, seed.expectedPushed, seed.expectedWorktree, seed.pushFails, seed.dirty], [axis, outcome, handoff, state, pushed, worktree, pushFails, true]);
      const repo = join(ctx.universeRoot, id, 'repo');
      const remote = join(ctx.universeRoot, id, 'remote.git');
      mkdirSync(repo, { recursive: true });
      git(repo, ['init', '-q', '-b', 'main']);
      git(repo, ['commit', '-q', '--allow-empty', '-m', 'Base']);
      git(repo, ['init', '--bare', '-q', '-b', 'main', remote]);
      git(repo, ['remote', 'add', salvage.remote, remote]);
      git(repo, ['push', '-q', salvage.remote, 'main']);
      let turns = 0;
      let drafts = 0;
      const driver = createChildHarnessFleetDriver({
        git(cwd, args) {
          if (args.includes('push') && pushFails) throw new Error(seed.pushError);
          return git(cwd, [...args]);
        },
        start(_argv, cwd) {
          const reply = seed.replies[turns++];
          writeFileSync(join(cwd, 'work.txt'), 'synthetic work');
          const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
          child.stdout = new EventEmitter();
          child.stderr = new EventEmitter();
          child.kill = () => true;
          setTimeout(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ sessionId: 'trial', reply }) + '\n')); child.emit('close', 0); }, 1);
          return child as unknown as ChildProcess;
        },
        rssBytes: () => null,
        prExists: () => false,
        openDraftPr() { drafts++; return new URL('71', pack.draftBase).href; },
      }, { afterDone: null, rulesGatePolicy: null, shipToHqPolicy: null, salvagePushPolicy: salvage });
      const runtime = Object.keys(policy.runtimes).find((key) => policy.runtimes[key]?.[1] === 'agent');
      ok(runtime);
      const { ref } = await driver.spawn({ owner: 'sim', goal: id, budget: JSON.stringify({ turns: seed.replies.length }), params: { repo, runtime, base: git(repo, ['rev-parse', 'HEAD']) } }, policy, () => {});
      const cleaned = await driver.cleanup!(ref, policy);
      const end = driver.end(ref)!;
      const tip = git(remote, ['for-each-ref', '--format=%(objectname)', 'refs/heads/' + salvage.branchPrefix + ref]);
      equal(Boolean(tip), pushed, id);
      equal(drafts, pushed ? 1 : 0, id);
      if (pushed) equal(git(remote, ['show', tip + ':work.txt']), 'synthetic work');
      else {
        ok(seed.pushError && end.reason.includes(`salvage push failed: ${seed.pushError}`), end.reason);
        equal(git(join(repo, policy.workspaceDir!, ref), ['show', 'HEAD:work.txt']), 'synthetic work');
        ok(existsSync(join(repo, policy.salvageDir!, ref, 'autopsy.json')));
      }
      equal(turns, seed.replies.length, id);
      equal(end.state, state, end.reason);
      equal(existsSync(join(repo, policy.workspaceDir!, ref)), worktree === 'kept');
      ctx.recorder.event('salvage.seed-result', { id, turns, state: end.state, pushed: Boolean(tip), drafts, kept: cleaned.kept?.length ?? 0 });
    }
    return { ok: true };
  },
}];
