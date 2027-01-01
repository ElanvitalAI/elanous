// Two independent fleet publications encounter the same occupied-name fault.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-C792E6E4D090BCCB0AD8-5036-PROOF',
  title: 'Two occupied fleet publication names retain their commits under fresh names',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'fleet-recovery-'));
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' },
    }).trim();
    const policy = loadFleetConductorPolicy();
    const failures: string[] = [];
    for (const goal of ['first', 'second']) {
      ctx.recorder.step(`Recover ${goal} fleet goal from branch-name-taken`);
      const origin = join(root, `${goal}.git`), work = join(root, goal);
      mkdirSync(origin); mkdirSync(work);
      git(origin, 'init', '-q', '--bare', '-b', 'main');
      git(work, 'init', '-q', '-b', 'main');
      git(work, 'commit', '-q', '--allow-empty', '-m', 'base');
      git(work, 'remote', 'add', 'origin', origin);
      git(work, 'push', '-q', 'origin', 'main');
      git(work, 'checkout', '-q', '-b', 'fleet/cell');
      git(work, 'commit', '-q', '--allow-empty', '-m', 'occupied');
      const occupied = git(work, 'rev-parse', 'HEAD');
      git(work, 'push', '-q', 'origin', 'fleet/cell');
      git(work, 'checkout', '-q', '-b', 'finished', 'main');
      writeFileSync(join(work, 'finished.txt'), `${goal} work\n`);
      git(work, 'add', 'finished.txt');
      git(work, 'commit', '-q', '-m', 'finished');
      const kept = git(work, 'rev-parse', 'HEAD');
      git(work, 'update-ref', `refs/elanous/security-recheck/${kept}`, kept);
      const calls: string[][] = [];
      let created = false;
      const gh = ((args: string[]) => {
        calls.push([...args]);
        const branch = args[args.indexOf('--head') + 1];
        const stdout = args[1] === 'list'
          ? (created && branch === 'fleet/cell-2' ? JSON.stringify([{ number: 77, url: 'https://github.com/sim/repo/pull/77', state: 'OPEN', headRefOid: kept }]) : '[]')
          : (created = true, 'https://github.com/sim/repo/pull/77');
        return { ok: true, stdout: Buffer.from(stdout), stderr: Buffer.from('') };
      }) as unknown as NonNullable<Parameters<typeof liveShipToHq>[3]>;
      const input = { host: 'sim', branch: 'fleet/cell', goalId: goal, title: 'work', body: 'work', securityCommit: kept, expectedHead: kept };
      const shipPolicy = { ...policy, ship: { ...policy.ship, labels: [] } };
      const result = liveShipToHq(input, shipPolicy, work, gh);
      if (!result.ok) {
        failures.push(`${goal}: ${result.detail}`);
        ctx.recorder.event('fleet.branch-name-taken.failed', { goal, detail: result.detail });
        continue;
      }
      assert.equal(result.branch, 'fleet/cell-2');
      assert.equal(result.head, kept);
      assert.equal(result.pr, 77);
      assert.equal(git(origin, 'rev-parse', 'refs/heads/fleet/cell'), occupied);
      assert.equal(git(origin, 'rev-parse', 'refs/heads/fleet/cell-2'), kept);
      const again = liveShipToHq(input, shipPolicy, work, gh);
      assert.equal(again.ok, true, JSON.stringify(again));
      if (!again.ok) throw new Error(JSON.stringify(again));
      assert.equal(again.branch, 'fleet/cell-2');
      assert.equal(again.head, kept);
      assert.equal(calls.filter(args => args[0] === 'pr' && args[1] === 'create').length, 1);
      const create = calls.find(args => args[0] === 'pr' && args[1] === 'create');
      assert(create);
      assert.equal(create[create.indexOf('--head') + 1], 'fleet/cell-2');
      ctx.recorder.event('fleet.branch-name-taken.recovered', { goal, branch: result.branch, pr: result.pr });
    }
    assert.deepEqual(failures, [], `fleet publications failed: ${failures.join('; ')}`);
    return { ok: true };
  },
}];
