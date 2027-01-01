import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' } }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-THAT-TURNS-A-REFUSAL-WAITS', title: 'A sensitive main repair reversal stops at HQ',
  async run(ctx) {
    const run = (name: string, old: string, next: string, goalId = 'FU-MAIN-123') => {
      const root = join(ctx.universeRoot, name), origin = join(root, 'origin.git'), worker = join(root, 'worker'), hq = join(root, 'hq'), ssh = join(root, 'ssh');
      mkdirSync(origin, { recursive: true }); mkdirSync(worker, { recursive: true });
      git(origin, 'init', '-q', '--bare', '-b', 'main'); git(worker, 'init', '-q', '-b', 'main');
      writeFileSync(join(worker, 'pod.test.ts'), old + '\n'); git(worker, 'add', '.'); git(worker, 'commit', '-qm', 'base');
      git(worker, 'remote', 'add', 'origin', origin); git(worker, 'push', '-q', 'origin', 'main'); git(root, 'clone', '-q', origin, hq);
      git(worker, 'checkout', '-qb', 'fleet/cell'); writeFileSync(join(worker, 'pod.test.ts'), next + '\n'); git(worker, 'add', '.'); git(worker, 'commit', '-qm', 'repair');
      writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd '${root}' && eval "$1"\n`, { mode: 0o755 });
      const base = loadFleetConductorPolicy(), policy = { ...base, placement: { ...base.placement, remoteRepo: 'worker' }, ship: { ...base.ship, gitSsh: ssh, labels: [] } };
      const gh = ((args: string[]) => args[1] === 'create' ? { ok: true, stdout: Buffer.from('https://example.invalid/pull/1'), stderr: Buffer.from('') } : { ok: true, stdout: Buffer.from('[]'), stderr: Buffer.from('') }) as NonNullable<Parameters<typeof liveShipToHq>[3]>;
      return liveShipToHq({ host: 'pad', branch: 'fleet/cell', goalId, title: 'Repair', body: 'Repair' }, policy, hq, gh);
    };
    const old = 'expect(pod).not.toContain(openRouterSecret);', positive = 'expect(pod).toContain(openRouterSecret);';
    const reversed = run('reversed', old, positive);
    assert.equal(reversed.ok, false);
    if (reversed.ok) throw Error('reversal shipped');
    assert.match(reversed.detail, /pod\.test\.ts/); assert.ok(reversed.detail.includes(old)); assert.ok(reversed.detail.includes(positive));
    assert.equal(run('ordinary', 'expect(cart).not.toContain(apple);', 'expect(cart).toContain(apple);').ok, true);
    assert.equal(run('other-goal', old, positive, 'OTHER-1').ok, true);
    assert.equal(run('stricter', old, `${old}\nexpect(pod).not.toContain(otherSecret);`).ok, true);
    const keyAbsent = 'expect(grokPod).not.toContain(openRouterSecret);';
    const keyPresent = 'expect(grokPod).toContain(openRouterSecret);';
    const fifth = run('grok-key', keyAbsent, keyPresent);
    assert.equal(fifth.ok, false, 'a main repair must not ship the Grok pod key reversal');
    if (fifth.ok) throw Error('Grok pod key reversal shipped');
    assert.ok(fifth.detail.includes(keyAbsent), 'the hold must identify the old refusal');
    assert.ok(fifth.detail.includes(keyPresent), 'the hold must identify the new permission');
    ctx.recorder.event('main-repair-stop', { checked: true });
    return { ok: true };
  },
}];
