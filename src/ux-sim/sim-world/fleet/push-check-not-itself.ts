// PUSH-CHECK-NOT-ITSELF — the push check of a checkout made inside a checkout calls the outer one once and ends.
// 12-24 07:18 it called itself: 5,286 processes, 62 of 64 GB, and the spot stopped answering ssh for 25 minutes.
// Real: git, worktrees, the installer and the hook. Synthetic: the repository and the hook its owner had before.
import { execFileSync, spawn } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function world(root: string) {
  const at = mkdtempSync(join(root, 'push-')), repo = join(at, 'repo'), remote = join(at, 'origin.git'), log = join(at, 'own-hook.log'), refuse = join(at, 'refuse');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(repo);
  git(at, 'init', '-q', '--bare', remote);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Sim'); git(repo, 'config', 'user.email', 'sim@example.invalid');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(repo, 'push', '-q', 'origin', 'main');   // the check compares with this main; without it, it would fetch the real one
  // the hook the owner of the repository had before any of ours
  mkdirSync(join(repo, '.git/hooks'), { recursive: true });
  writeFileSync(join(repo, '.git/hooks/pre-push'), `#!/bin/sh\necho called >> '${log}'\n[ ! -f '${refuse}' ]\n`); chmodSync(join(repo, '.git/hooks/pre-push'), 0o755);
  const tree = (name: string) => { const path = join(at, name); git(repo, 'worktree', 'add', '-q', '--detach', path); return path; };
  const push = (cwd: string) => new Promise<{ ended: boolean; code: number | null; said: string }>(resolve => {
    // the name of a saved copy: this scene is about who calls whom, not about types
    const head = git(cwd, 'rev-parse', 'HEAD'), child = spawn('git', ['push', '-q', 'origin', `HEAD:refs/heads/wt-backup/sim/tree-${head.slice(0, 8)}`],
      { cwd, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '', ended = true;
    child.stderr.on('data', b => { said += b; });
    const cut = setTimeout(() => { ended = false; try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } }, 20_000);
    child.on('close', code => { clearTimeout(cut); resolve({ ended, code, said }); });
  });
  const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0;
  const pushed = () => git(at, '--git-dir', remote, 'for-each-ref', '--format=%(refname)');
  return { at, repo, git, tree, push, calls, pushed, refuse, inherit: (cwd: string, hooks: string) => git(cwd, 'config', '--worktree', 'core.hooksPath', hooks) };
}

const cases: Record<string, (w: ReturnType<typeof world>) => Promise<void>> = {
  'a checkout with the owner\'s own hook calls it once': async w => {
    const a = w.tree('a'); installCapsulePush(a);
    const r = await w.push(a);
    assert.deepEqual([r.ended, r.code, w.calls()], [true, 0, 1], r.said); assert.match(w.pushed(), /wt-backup/);
  },
  'a checkout made inside a checkout calls the outer check once, and that one the owner\'s': async w => {
    const a = w.tree('a'), outer = installCapsulePush(a)!, b = w.tree('b'); w.inherit(b, outer); installCapsulePush(b);
    const r = await w.push(b);
    assert.deepEqual([r.ended, r.code, w.calls()], [true, 0, 1], r.said);
  },
  'what the outer check refuses is not pushed': async w => {
    const a = w.tree('a'), outer = installCapsulePush(a)!, b = w.tree('b'); w.inherit(b, outer); installCapsulePush(b);
    writeFileSync(w.refuse, '');
    const r = await w.push(b);
    assert.equal(r.ended, true); assert.notEqual(r.code, 0); assert.doesNotMatch(w.pushed(), /wt-backup/);
  },
  'installing again, also by another name of the same folder, adds no call': async w => {
    const a = w.tree('a'), dir = installCapsulePush(a)!, other = join(w.at, 'same'); symlinkSync(dir, other);
    w.inherit(a, other); installCapsulePush(a); installCapsulePush(a);
    const r = await w.push(a);
    assert.deepEqual([r.ended, r.code, w.calls()], [true, 0, 1], r.said);
  },
  'a link an older version left to itself is taken away by the next install': async w => {
    const a = w.tree('a'), dir = installCapsulePush(a)!; rmSync(join(dir, 'previous')); symlinkSync(join(dir, 'pre-push'), join(dir, 'previous')); installCapsulePush(a);
    const r = await w.push(a);
    assert.deepEqual([r.ended, r.code], [true, 0], r.said);
  },
  'a link to itself that is still there ends in a refusal that names it': async w => {
    const a = w.tree('a'), dir = installCapsulePush(a)!; rmSync(join(dir, 'previous')); symlinkSync(join(dir, 'pre-push'), join(dir, 'previous'));
    const r = await w.push(a);
    assert.equal(r.ended, true); assert.notEqual(r.code, 0); assert.match(r.said, /was called again by the check before it/); assert.doesNotMatch(w.pushed(), /wt-backup/);
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PUSH-CHECK-NOT-ITSELF',
  title: 'The push check of a checkout made inside a checkout calls the outer one once and ends',
  async run(ctx) {
    const wrong: string[] = [];
    for (const [name, go] of Object.entries(cases)) {
      const w = world(ctx.universeRoot);
      try { await go(w); ctx.recorder.event('push-check', { name, ok: true }); }
      catch (e) { wrong.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); ctx.recorder.event('push-check', { name, ok: false }); }
      finally { rmSync(w.at, { recursive: true, force: true }); }
    }
    return wrong.length ? simWorldFailure(wrong.join('\n')) : { ok: true };
  },
}];
