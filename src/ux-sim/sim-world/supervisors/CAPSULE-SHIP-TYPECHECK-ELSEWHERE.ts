import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkShipHead, installCapsulePush, pushFeedback } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function runHandOver(root: string, env: Readonly<Record<string, string>>, ratchet: 'green' | 'red', missingDeps = false) {
  const cwd = join(root, 'tree');
  const remote = join(root, 'origin.git');
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(join(cwd, 'scripts/ratchets'), { recursive: true });
  mkdirSync(join(cwd, 'test'), { recursive: true });
  git('init', '-qb', 'main');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'simkit@example.invalid');
  if (missingDeps) writeFileSync(join(cwd, 'bun.lock'), 'not-a-valid-lockfile\n');
  writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), `console.error('no-free-slot'); process.exit(1);\n`);
  writeFileSync(join(cwd, 'scripts/ci-isolation-hardcode-gate.ts'), `process.exit(${ratchet === 'red' ? 1 : 0});\n`);
  for (const f of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) {
    writeFileSync(join(cwd, f), `import { test } from 'bun:test'; test('ok', () => {});\n`);
  }
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('push', '-q', 'origin', 'main');

  const hooks = installCapsulePush(cwd);
  if (!hooks) throw new Error('installCapsulePush returned undefined');

  writeFileSync(join(cwd, 'change.ts'), 'export const x = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'work');
  const head = git('rev-parse', 'HEAD');

  const saved = { ...process.env };
  try {
    Object.assign(process.env, env);
    let handed = true;
    try {
      checkShipHead(cwd, hooks, head);
    } catch {
      handed = false;
    }
    const typecheckPassed = existsSync(join(hooks, 'typecheck-passed'))
      && readFileSync(join(hooks, 'typecheck-passed'), 'utf8').includes(head);
    const feedback = pushFeedback(hooks);
    const pushed = spawnSync('git', ['push', '-q', 'origin', 'HEAD:refs/heads/own'], { cwd }).status === 0;
    return { handed, pushed, typecheckPassed, feedbackKind: feedback?.message.split(' ')[0] ?? null };
  } finally {
    for (const k of Object.keys(env)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const noRoom = runHandOver(join(ctx.universeRoot, 'no-room'), { ELANOUS_CAPSULE_TYPECHECK: 'pregate' }, 'green');
  const noRoomMissingDeps = runHandOver(join(ctx.universeRoot, 'no-room-missing-deps'), { ELANOUS_CAPSULE_TYPECHECK: 'pregate' }, 'green', true);
  const noRoomRedRule = runHandOver(join(ctx.universeRoot, 'no-room-red-rule'), { ELANOUS_CAPSULE_TYPECHECK: 'pregate' }, 'red');
  const room = runHandOver(join(ctx.universeRoot, 'room'), {}, 'green');

  const got = { noRoom, noRoomMissingDeps, noRoomRedRule, room };
  const want = {
    noRoom: { handed: true, pushed: false, typecheckPassed: false, feedbackKind: null },
    noRoomMissingDeps: { handed: true, pushed: false, typecheckPassed: false, feedbackKind: null },
    noRoomRedRule: { handed: false, pushed: false, typecheckPassed: false, feedbackKind: 'harvest-autopsy' },
    room: { handed: false, pushed: false, typecheckPassed: false, feedbackKind: 'pre-push-tsc-red' },
  };
  ctx.recorder.event('capsule-ship-typecheck-elsewhere', got);
  return JSON.stringify(got) === JSON.stringify(want)
    ? { ok: true }
    : { ok: false, reason: 'capsule ship hand-over did not skip only typecheck under ELANOUS_CAPSULE_TYPECHECK=pregate', diff: JSON.stringify({ got, want }) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-SHIP-TYPECHECK-ELSEWHERE',
  title: 'Capsule ship hand-over skips only typecheck when ELANOUS_CAPSULE_TYPECHECK=pregate',
  run,
}];
