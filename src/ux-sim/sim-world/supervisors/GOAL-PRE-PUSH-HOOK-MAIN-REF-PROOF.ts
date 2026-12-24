// GOAL-PRE-PUSH-HOOK-MAIN-REF-PROOF — PRE-PUSH-HOOK-MAIN-REF (#48516 df432dd0).
// A capsule launched for a repair goal installs the pre-push typecheck hook (installCapsulePush, #48306) in its checkout. The hook
// used to compute `git merge-base <head> origin/main`, so a repair whose code was fine was refused in any checkout without that
// ref. It now resolves main through one resolver: the policy-selected capsule remote, then another remote whose URL is the
// configured repo URL, then a fetch of main from that URL into a private ref (refs/capsule-hook/…, removed afterwards).
// The scene drives the REAL child-harness fleet driver (createChildHarnessFleetDriver via repairWorld): capsule worktree of the
// cache repo · agy-brain env · repair goal on an open PR (pushed through the hook) and a closed PR (refused before launch).
// Layouts: (a) origin/main ref deleted, main only via the configured URL fetch · (b) a non-origin remote whose URL is the
// configured repo URL carries main while origin/main is gone. E1: the installed hook reverted to `origin/main` → the same
// launches end not-done and the PR branch does not move. E2: bootProof shows test / sim universes and --fake-llm pin the fake provider.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devNull } from 'node:os';
import { loadRemoteUniversePolicy } from '../../../worker/remote-universe.js';
import type { SimWorldScenario } from '../types.js';
import { repairWorld } from './FLEET-BATCH-PR-REPAIR-NO-COMMIT.js';
import { bootProof } from './GOAL-FLEET-REPAIR-NO-COMMIT-PROOF.js';

const AGY = { ELANOUS_LLM_MODEL: 'agy:fixture', ELANOUS_HAND_BRAIN: 'agy' };
const FIXED = 'origin/main';
const CALL = 'resolveMainBase(head)';
const gitEnv = { GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...gitEnv } }).trim();
const tryGit = (cwd: string, ...args: string[]) => { try { return git(cwd, ...args); } catch { return ''; } };

export type Layout = 'no-origin-main' | 'non-origin-remote';

export async function layoutProof(root: string, layout: Layout, disable: boolean) {
  const world = repairWorld(root, [1, 2], AGY, gitEnv);
  const repo = join(root, 'repo');
  const remote = join(root, 'remote.git');
  // The configured repo URL resolves to this world's bare remote (no network). Linked worktrees share this config.
  git(repo, 'config', `url.${remote}.insteadOf`, loadRemoteUniversePolicy().repoUrl);
  git(repo, 'update-ref', '-d', 'refs/remotes/origin/main');
  if (layout === 'non-origin-remote') {
    git(repo, 'remote', 'add', 'mirror', loadRemoteUniversePolicy().repoUrl);
    git(repo, 'fetch', '-q', 'mirror', '+refs/heads/main:refs/remotes/mirror/main');
  }
  let hooked = false, mutated = false, noOriginMain = false;
  const end = await world.spawn(1, async (checkout) => {
    // The capsule worktree's own git dir holds the installed hook (`<gitdir>/capsule-hooks`, pinned on the repair push).
    const capsules = readdirSync(join(repo, '.git', 'worktrees')).map(name => join(repo, '.git', 'worktrees', name, 'capsule-hooks'))
      .filter(hooks => existsSync(join(hooks, 'check.ts')));
    hooked = capsules.length === 1;
    noOriginMain = tryGit(checkout, 'rev-parse', '--verify', '-q', 'refs/remotes/origin/main') === '';
    if (hooked && disable) {
      const file = join(capsules[0]!, 'check.ts');
      const source = readFileSync(file, 'utf8');
      mutated = source.includes(CALL);
      writeFileSync(file, source.replace(CALL, `git('merge-base', head, '${FIXED}')`));
      // Single-turn fake child in repairWorld cannot run askBody retry turns; exhaust hook repair budget so refusal surfaces directly.
      const settingsFile = join(capsules[0]!, 'settings.json');
      const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, unknown>;
      writeFileSync(settingsFile, JSON.stringify({ ...settings, repairs: 0 }));
    }
    writeFileSync(join(checkout, 'pr-1.ts'), 'export const pr1 = 2;\n');
    return { stage: 'worktree-completed', ok: true };
  });
  const tip = world.remoteHead(1);
  const closed = (() => { world.states.set(2, 'CLOSED'); return world.spawn(2, 'repair').then(() => '', e => String(e?.message ?? e)); })();
  return {
    hooked, mutated, state: end.state,
    delivered: tip !== world.heads.get(1) && world.has(tip, 'pr-1.ts') && tryGit(repo, 'show', `${tip}:pr-1.ts`) === 'export const pr1 = 2;',
    reported: end.last.startsWith(`CHILD_RESULT LAND-REPAIR-1 pr=1 head=${tip.slice(0, 12)} `),
    privateRefsLeft: tryGit(repo, 'for-each-ref', 'refs/capsule-hook'),
    noOriginMain,
    closedRefused: await closed, starts: world.starts, reason: end.reason,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PRE-PUSH-HOOK-MAIN-REF-PROOF',
  title: 'Capsule pre-push hook resolves main via policy remote or configured-URL fetch in any checkout layout',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'main-ref-'));
    try {
      const boot = bootProof(mkdtempSync(join(dir, 'boot-')));
      const { agy, claude, ...isolated } = boot;
      ctx.recorder.event('pre-push.boot', { agy: agy.provider, isolated: Object.fromEntries(Object.entries(isolated).map(([k, v]) => [k, v.provider])) });
      if (agy.provider !== 'acp:agy' || agy.fake || Object.values(isolated).some(route => route.provider !== 'test-fake-llm' || route.requests !== 0))
        return { ok: false, reason: 'E2 fake provider pin', diff: JSON.stringify(boot) };
      for (const layout of ['no-origin-main', 'non-origin-remote'] as const) {
        const seen = await layoutProof(join(dir, layout), layout, false);
        ctx.recorder.event('pre-push.layout', { layout, ...seen });
        if (!seen.hooked || seen.state !== 'done' || !seen.delivered || !seen.reported || seen.privateRefsLeft !== '' || !seen.noOriginMain
          || seen.closedRefused !== 'repair target #2 is CLOSED — nothing to repair' || seen.starts !== 1)
          return { ok: false, reason: `C1 ${layout}: valid repair not pushed through the hook`, diff: JSON.stringify(seen) };
      }
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
