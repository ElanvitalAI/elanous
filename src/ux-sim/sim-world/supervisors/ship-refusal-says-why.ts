import assert from 'node:assert/strict';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' } }).trim();

function hqRefusals(root: string) {
  const origin = join(root, 'origin.git'), worker = join(root, 'worker'), hq = join(root, 'hq'), ssh = join(root, 'ssh');
  mkdirSync(origin, { recursive: true }); mkdirSync(worker, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main'); git(worker, 'init', '-q', '-b', 'main');
  git(worker, 'commit', '-q', '--allow-empty', '-m', 'base'); git(worker, 'remote', 'add', 'origin', origin); git(worker, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', origin, hq); git(worker, 'checkout', '-q', '-b', 'fleet/cell'); git(worker, 'commit', '-q', '--allow-empty', '-m', 'work');
  writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd '${root}' && eval "$1"\n`, { mode: 0o755 });
  const base = loadFleetConductorPolicy();
  const policy = { ...base, placement: { ...base.placement, remoteRepo: 'worker' }, ship: { ...base.ship, gitSsh: ssh, labels: [] } };
  const gh = ((args: string[]) => args[1] === 'create'
    ? { ok: false, stdout: Buffer.from(''), stderr: Buffer.from('first line\nGitHub refused https://demo-user:demo-password@example.invalid/ ghp_abcdefghijklmnopqrstuvwxyz1234567890') }
    : { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.from('') }) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
  const input = { host: 'pad', branch: 'fleet/cell', goalId: 'CELL', title: 'Cell', body: 'Body' };
  const hook = join(hq, '.git', 'hooks', 'pre-push');
  writeFileSync(hook, '#!/bin/sh\necho "cannot lock ref https://demo-user:demo-password@example.invalid/ ghp_abcdefghijklmnopqrstuvwxyz1234567890" >&2\nexit 1\n', { mode: 0o755 });
  const push = liveShipToHq(input, policy, hq, gh);
  unlinkSync(hook);
  const pr = liveShipToHq(input, policy, hq, gh);
  assert.equal(push.ok, false); assert.equal(pr.ok, false);
  if (push.ok || pr.ok) throw Error('Expected refusals');
  assert.match(push.detail, /cannot lock ref https:\/\/\*\*\*@example\.invalid\/ ghp_\*\*\*/);
  assert.match(push.detail, /error: failed to push some refs/);
  assert.match(pr.detail, /GitHub refused https:\/\/\*\*\*@example\.invalid\/ ghp_\*\*\*/);
  assert.doesNotMatch(push.detail + pr.detail, /demo-user:demo-password|ghp_abcdefghijklmnopqrstuvwxyz1234567890/);
}
import { canaryScene } from '../fleet/fleet-canary-after-rail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHIP-REFUSAL-SAYS-WHY', title: 'HQ reports redacted refusal reasons',
  async run(ctx) {
    hqRefusals(join(ctx.universeRoot, 'hq-refusal'));
    const rows = await canaryScene(join(ctx.universeRoot, 'refusal'), 'refusal');
    const detail = rows.map(row => row.detail).join('\n');
    assert.match(detail, /cannot lock ref/);
    assert.match(detail, /failed to push some refs/);
    assert.match(detail, /https:\/\/\*\*\*@example\.invalid\/ ghp_\*\*\*/);
    assert.doesNotMatch(detail, /demo-user:demo-password|ghp_abcdefghijklmnopqrstuvwxyz1234567890/);
    ctx.recorder.event('refusal', { checked: true });
    return { ok: true };
  },
}];
