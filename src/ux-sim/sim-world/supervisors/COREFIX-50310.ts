import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkShipHead, installCapsulePush, pushCheckPassed } from '../../../worker/capsule-pre-push.js';
import { codeMemberScene } from '../fleet/subagent-code-member.js';
import type { SimWorldScenario } from '../types.js';

function hookCase(root: string, previous: boolean): boolean {
  mkdirSync(root, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'Sim');
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'scripts', 'ci-typecheck-changed.ts'), 'process.exit(0);\n');
  git('add', '.'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
  if (previous) {
    const hook = join(root, '.git/hooks/pre-push'); writeFileSync(hook, '#!/bin/sh\nexit 1\n'); chmodSync(hook, 0o755);
  }
  const dir = installCapsulePush(root)!;
  writeFileSync(join(root, 'change.ts'), 'export const change = 1;\n'); git('add', '.'); git('commit', '-qm', 'work');
  const head = git('rev-parse', 'HEAD'), saved = process.env.ELANOUS_CAPSULE_TYPECHECK;
  try {
    process.env.ELANOUS_CAPSULE_TYPECHECK = 'pregate';
    let rejected = false; try { checkShipHead(root, dir, head); } catch { rejected = true; }
    return previous ? rejected : !rejected && !pushCheckPassed(dir, head);
  } finally {
    if (saved === undefined) delete process.env.ELANOUS_CAPSULE_TYPECHECK; else process.env.ELANOUS_CAPSULE_TYPECHECK = saved;
  }
}

// Handover skips the compiler, but the same head's real push must still invoke it and be refused.
function sameHeadAfterPregate(root: string): { name: string; ok: boolean; expected: string; observed: string }[] {
  mkdirSync(root, { recursive: true });
  const repo = join(root, 'repo'), origin = join(root, 'origin.git');
  mkdirSync(repo);
  execFileSync('git', ['init', '--bare', '-q', origin]);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'user.name', 'Sim');
  git('remote', 'add', 'origin', origin);
  mkdirSync(join(repo, 'scripts'));
  writeFileSync(join(repo, 'scripts', 'ci-typecheck-changed.ts'), "console.error('same-head-typecheck-ran'); process.exit(1);\n");
  git('add', '.'); git('commit', '-qm', 'base'); git('push', '-q', 'origin', 'HEAD:main');
  git('fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
  const dir = installCapsulePush(repo)!;
  writeFileSync(join(repo, 'change.ts'), 'export const change = 1;\n'); git('add', '.'); git('commit', '-qm', 'work');
  const head = git('rev-parse', 'HEAD');
  const saved = process.env.ELANOUS_CAPSULE_TYPECHECK;
  try {
    process.env.ELANOUS_CAPSULE_TYPECHECK = 'pregate';
    checkShipHead(repo, dir, head);
    const recorded = pushCheckPassed(dir, head);
    const pushed = spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/work'], { cwd: repo, encoding: 'utf8', env: process.env });
    const ran = (pushed.stderr ?? '').includes('same-head-typecheck-ran');
    const remote = spawnSync('git', ['--git-dir', origin, 'rev-parse', '--verify', 'refs/heads/work'], { encoding: 'utf8' });
    return [
      { name: 'pregate recorded the unverified head', ok: !recorded, expected: 'false', observed: String(recorded) },
      { name: 'same-head typecheck ran', ok: ran, expected: 'true', observed: String(ran) },
      { name: 'same-head push was rejected', ok: pushed.status !== null && pushed.status !== 0, expected: 'nonzero', observed: String(pushed.status) },
      { name: 'same-head remote branch exists', ok: remote.status !== 0, expected: 'false', observed: String(remote.status === 0) },
    ];
  } finally {
    if (saved === undefined) delete process.env.ELANOUS_CAPSULE_TYPECHECK; else process.env.ELANOUS_CAPSULE_TYPECHECK = saved;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50310', title: 'Push bypass, previous hooks and incomplete gate proof',
  async run(ctx) {
    const checks: { name: string; ok: boolean; expected?: string; observed: string }[] = [];
    for (const [name, kind] of [['switched', 'push-bypass-switch'], ['multiple', 'push-bypass-multiple'], ['previous-input', 'push-bypass-previous'], ['clean', 'push-bypass-green'], ['rejected', 'push-bypass-red']] as const) {
      try { const r = await codeMemberScene(join(ctx.universeRoot, name), kind); checks.push({ name, ok: r.ok, observed: JSON.stringify(r) }); }
      catch (e) { checks.push({ name, ok: false, observed: String(e) }); }
    }
    for (const previous of [true, false]) {
      const name = previous ? 'previous-hook' : 'incomplete';
      try { const ok = hookCase(join(ctx.universeRoot, name), previous); checks.push({ name, ok, observed: String(ok) }); }
      catch (e) { checks.push({ name, ok: false, observed: String(e) }); }
    }
    try { checks.unshift(...sameHeadAfterPregate(join(ctx.universeRoot, 'same-head'))); }
    catch (e) { checks.push({ name: 'same-head setup', ok: false, observed: String(e) }); }
    const failures = checks.filter(c => !c.ok).flatMap(c => ['C1', 'E1', 'U1'].map(row => `${row} ${c.name}: expected ${c.expected ?? 'true'}, observed ${c.observed.replace(/[\r\n\u2028]+/g, ' ')}`));
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
