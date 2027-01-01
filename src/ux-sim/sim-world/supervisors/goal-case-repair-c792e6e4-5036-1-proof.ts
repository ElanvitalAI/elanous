// GOAL-CASE-REPAIR-C792E6E4-5036-1-PROOF — publication names do not overwrite another attempt.
// The scene enters the shipped branch-publication helper and fakes only the remote read/push doors.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publishWithFreshBranch, isPublicationBranchCollision, liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'f'.repeat(40);
const OCCUPIED = 'a'.repeat(40);
const advertised = (head: string, branch: string) => `${head}\trefs/heads/${branch}\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-C792E6E4-5036-1-PROOF',
  title: 'Fresh publication branch survives occupied and raced names',
  async run(ctx) {
    ctx.recorder.step('HQ ships the finished commit without changing a divergent remote branch');
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'publication-'));
    const origin = join(root, 'origin.git'), work = join(root, 'work');
    mkdirSync(origin); mkdirSync(work);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' },
    }).trim();
    git(origin, 'init', '-q', '--bare', '-b', 'main');
    git(work, 'init', '-q', '-b', 'main');
    git(work, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(work, 'remote', 'add', 'origin', origin);
    git(work, 'push', '-q', 'origin', 'main');
    git(work, 'checkout', '-q', '-b', 'fleet/cell');
    git(work, 'commit', '-q', '--allow-empty', '-m', 'occupied');
    const occupiedCommit = git(work, 'rev-parse', 'HEAD');
    git(work, 'push', '-q', 'origin', 'fleet/cell');
    git(work, 'checkout', '-q', '-b', 'finished', 'main');
    writeFileSync(join(work, 'finished.txt'), 'original work\n');
    git(work, 'add', 'finished.txt'); git(work, 'commit', '-q', '-m', 'finished');
    const finishedCommit = git(work, 'rev-parse', 'HEAD');
    git(work, 'update-ref', `refs/elanous/security-recheck/${finishedCommit}`, finishedCommit);
    const policy = loadFleetConductorPolicy();
    const requests: string[][] = [];
    let created = false;
    const gh = ((args: string[]) => {
      requests.push([...args]);
      const branch = args[args.indexOf('--head') + 1];
      const response = args[1] === 'list'
        ? (created && branch === 'fleet/cell-2' ? JSON.stringify([{ number: 77, url: 'https://github.com/sim/repo/pull/77', state: 'OPEN', headRefOid: finishedCommit }]) : '[]')
        : (created = true, 'https://github.com/sim/repo/pull/77');
      return { ok: true, stdout: Buffer.from(response), stderr: Buffer.from('') };
    }) as unknown as NonNullable<Parameters<typeof liveShipToHq>[3]>;
    const shipped = liveShipToHq({ host: 'sim', branch: 'fleet/cell', goalId: 'CELL', title: 'work', body: 'work', securityCommit: finishedCommit, expectedHead: finishedCommit },
      { ...policy, ship: { ...policy.ship, labels: [] } }, work, gh);
    assert.equal(shipped.ok, true, JSON.stringify(shipped));
    if (!shipped.ok) throw new Error(JSON.stringify(shipped));
    assert.equal(shipped.head, finishedCommit);
    assert.equal(shipped.branch, 'fleet/cell-2');
    assert.equal(shipped.pr, 77);
    assert.equal(git(origin, 'rev-parse', 'refs/heads/fleet/cell'), occupiedCommit);
    assert.equal(git(origin, 'rev-parse', 'refs/heads/fleet/cell-2'), finishedCommit);
    const create = requests.find(args => args[0] === 'pr' && args[1] === 'create');
    assert(create);
    assert.equal(create[create.indexOf('--head') + 1], 'fleet/cell-2');
    const again = liveShipToHq({ host: 'sim', branch: 'fleet/cell', goalId: 'CELL', title: 'work', body: 'work', securityCommit: finishedCommit, expectedHead: finishedCommit },
      { ...policy, ship: { ...policy.ship, labels: [] } }, work, gh);
    assert.equal(again.ok, true, JSON.stringify(again));
    if (!again.ok) throw new Error(JSON.stringify(again));
    assert.equal(again.pr, 77);
    assert.equal(again.branch, 'fleet/cell-2');
    assert.equal(again.head, finishedCommit);
    assert.equal(requests.filter(args => args[0] === 'pr' && args[1] === 'create').length, 1);
    ctx.recorder.event('fleet.publication-real-hq', { branch: shipped.branch, pr: shipped.pr, retained: true });

    ctx.recorder.step('occupied divergent branch gets a fresh name');
    const occupiedReads: string[] = [];
    const occupiedPushes: string[] = [];
    const occupied = publishWithFreshBranch(
      'fleet/implement-case-repair-c792e6e4',
      branch => {
        occupiedReads.push(branch);
        return branch === 'fleet/implement-case-repair-c792e6e4'
          ? { status: 0, stdout: advertised(OCCUPIED, branch) }
          : { status: 0, stdout: '' };
      },
      branch => { occupiedPushes.push(`${HEAD}:refs/heads/${branch}`); return { status: 0, stdout: '' }; },
    );
    assert.deepEqual(occupied, { ok: true, branch: 'fleet/implement-case-repair-c792e6e4-2' });
    assert.deepEqual(occupiedReads, ['fleet/implement-case-repair-c792e6e4', 'fleet/implement-case-repair-c792e6e4-2']);
    assert.deepEqual(occupiedPushes, [`${HEAD}:refs/heads/fleet/implement-case-repair-c792e6e4-2`]);

    ctx.recorder.step('an empty candidate claimed concurrently advances once');
    const racedPushes: string[] = [];
    const raced = publishWithFreshBranch(
      'fleet/sim-scene-case-repair-c792e6e4',
      branch => ({ status: 0, stdout: '' }),
      branch => {
        racedPushes.push(`${HEAD}:refs/heads/${branch}`);
        return branch.endsWith('-2') ? { status: 0, stdout: '' } : { status: 1, stderr: '! [rejected] (non-fast-forward)' };
      },
    );
    assert.deepEqual(raced, { ok: true, branch: 'fleet/sim-scene-case-repair-c792e6e4-2' });
    assert.deepEqual(racedPushes, [
      `${HEAD}:refs/heads/fleet/sim-scene-case-repair-c792e6e4`,
      `${HEAD}:refs/heads/fleet/sim-scene-case-repair-c792e6e4-2`,
    ]);
    assert.equal(isPublicationBranchCollision({ status: 1, stderr: '! [rejected] (non-fast-forward)' }), true);

    ctx.recorder.step('transport and authorization errors are not branch collisions');
    const failedPushes: string[] = [];
    const failed = publishWithFreshBranch(
      'fleet/implement-case-repair-c792e6e4',
      branch => ({ status: 0, stdout: '' }),
      branch => { failedPushes.push(branch); return { status: 128, stderr: 'remote: Permission denied (publickey).' }; },
    );
    assert.equal(failed.ok, false);
    if (failed.ok) throw new Error('authorization failure was reported as success');
    assert.equal(failed.step, 'push');
    assert.deepEqual(failedPushes, ['fleet/implement-case-repair-c792e6e4']);
    assert.equal(isPublicationBranchCollision({ status: 128, stderr: 'remote: Permission denied (publickey).' }), false);

    ctx.recorder.event('fleet.publication-branch-repair', {
      occupied: 'fleet/implement-case-repair-c792e6e4-2',
      raced: 'fleet/sim-scene-case-repair-c792e6e4-2',
      retainedHead: HEAD,
      authRetries: failedPushes.length,
    });
    return { ok: true };
  },
}];
