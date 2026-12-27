import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkShipHead,
  guardSubagentResult,
  installCapsulePush,
  pushCheckPassed,
  pushFeedback,
} from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface HandOverCaseOptions {
  readonly root: string;
  readonly env: Readonly<Record<string, string>>;
  readonly rule: 'green' | 'red';
  readonly security: 'green' | 'red';
  readonly missingDeps: boolean;
  readonly checkRepeatedAndPregate?: boolean;
}

function spawnShipAsync(cwd: string, hooks: string, head: string, env: Readonly<Record<string, string>>): Promise<number | null> {
  return new Promise((resolve, reject) => {
    const child = spawn('bun', [join(hooks, 'check.ts'), 'origin', '', '--ship'], {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.on('error', reject);
    child.on('close', code => resolve(code));
    child.stdin.end(`HEAD ${head} refs/heads/ship ${'0'.repeat(40)}\n`);
  });
}

async function runHandOverCase(opts: HandOverCaseOptions) {
  const cwd = join(opts.root, 'tree');
  const remote = join(opts.root, 'origin.git');
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  mkdirSync(join(cwd, 'scripts/ratchets'), { recursive: true });
  mkdirSync(join(cwd, 'test'), { recursive: true });
  git('init', '-qb', 'main');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('config', 'user.name', 'SimKit');
  git('config', 'user.email', 'simkit@example.invalid');

  if (opts.missingDeps) {
    writeFileSync(join(cwd, 'bun.lock'), 'not-a-valid-lockfile\n');
    mkdirSync(join(cwd, 'apps/pwa'), { recursive: true });
    writeFileSync(join(cwd, 'apps/pwa/bun.lock'), 'not-a-valid-lockfile\n');
  }
  writeFileSync(
    join(cwd, 'scripts/ci-typecheck-changed.ts'),
    `console.error("src/change.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'."); process.exit(1);\n`,
  );
  writeFileSync(join(cwd, 'scripts/ci-isolation-hardcode-gate.ts'), `process.exit(${opts.rule === 'red' ? 1 : 0});\n`);
  for (const f of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) {
    writeFileSync(join(cwd, f), `import { test } from 'bun:test'; test('ok', () => {});\n`);
  }
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('push', '-q', 'origin', 'main');
  git('update-ref', 'refs/remotes/origin/main', base);

  const hooks = installCapsulePush(cwd);
  if (!hooks) throw new Error('installCapsulePush returned undefined');
  guardSubagentResult(hooks, base, undefined, remote);

  if (opts.security === 'red') {
    mkdirSync(join(cwd, 'src/oauth'), { recursive: true });
    writeFileSync(join(cwd, 'src/oauth/x.ts'), 'export const token = "secret";\n');
  } else {
    writeFileSync(join(cwd, 'change.ts'), 'export const x: number = "bad";\n');
    if (opts.missingDeps) writeFileSync(join(cwd, 'apps/pwa/page.ts'), 'export const p = 1;\n');
  }
  git('add', '-A');
  git('commit', '-qm', 'work');
  const head = git('rev-parse', 'HEAD');

  const saved = { ...process.env };
  try {
    Object.assign(process.env, opts.env);
    let handed = true;
    try {
      checkShipHead(cwd, hooks, head);
    } catch {
      handed = false;
    }
    const typecheckPassed = existsSync(join(hooks, 'typecheck-passed'))
      && readFileSync(join(hooks, 'typecheck-passed'), 'utf8').includes(head);
    const passed = pushCheckPassed(hooks, head);
    const feedback = pushFeedback(hooks);
    const depsInstalled = existsSync(join(cwd, 'node_modules/bun-types')) || existsSync(join(cwd, 'apps/pwa/node_modules/next'));

    if (!opts.checkRepeatedAndPregate) {
      return {
        handed,
        passed,
        typecheckPassed,
        depsInstalled,
        feedbackKind: feedback?.message.split(' ')[0] ?? null,
      };
    }

    // Repeated handover: twice in a row on the same head must still succeed without recording a pass.
    let repeatedHanded = true;
    try {
      checkShipHead(cwd, hooks, head);
    } catch {
      repeatedHanded = false;
    }
    const repeatedPassed = pushCheckPassed(hooks, head);
    const repeatedTypecheckPassed = existsSync(join(hooks, 'typecheck-passed'))
      && readFileSync(join(hooks, 'typecheck-passed'), 'utf8').includes(head);

    // Concurrent handover: two processes at once must both succeed without hanging or recording a pass.
    const concurrentCodes = await Promise.all([
      spawnShipAsync(cwd, hooks, head, opts.env),
      spawnShipAsync(cwd, hooks, head, opts.env),
    ]);
    const concurrentAllOk = concurrentCodes.every(code => code === 0);
    const concurrentPassed = pushCheckPassed(hooks, head);
    const concurrentTypecheckPassed = existsSync(join(hooks, 'typecheck-passed'))
      && readFileSync(join(hooks, 'typecheck-passed'), 'utf8').includes(head);

    // Recovery after a cut in the middle: stale mission/waits-for-types and feedback left by an interrupted run
    // are cleared on retry while still leaving passed and typecheck-passed unrecorded.
    mkdirSync(join(hooks, 'mission'), { recursive: true });
    writeFileSync(join(hooks, 'mission/waits-for-types'), head);
    writeFileSync(join(hooks, 'feedback'), JSON.stringify({ message: 'interrupted — push refused.', retry: true, checkout: cwd }));
    let afterCutHanded = true;
    try {
      checkShipHead(cwd, hooks, head);
    } catch {
      afterCutHanded = false;
    }
    const afterCutClearedStale = !existsSync(join(hooks, 'mission/waits-for-types')) && pushFeedback(hooks) === null;
    const afterCutPassed = pushCheckPassed(hooks, head);
    const afterCutTypecheckPassed = existsSync(join(hooks, 'typecheck-passed'))
      && readFileSync(join(hooks, 'typecheck-passed'), 'utf8').includes(head);

    // Subsequent pregate typecheck: ci-typecheck-changed rejects the type error.
    const pregateRun = spawnSync('bun', ['run', 'scripts/ci-typecheck-changed.ts', '--local'], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, TSC_BASE_REF: base },
    });
    const pregateRejectedTypeError = pregateRun.status !== 0 && (pregateRun.stderr ?? '').includes('error TS2322');

    // Subsequent non-ship push on a gate host with deps installed must still run typecheck and refuse it.
    mkdirSync(join(cwd, 'node_modules/bun-types'), { recursive: true });
    mkdirSync(join(cwd, 'apps/pwa/node_modules/next'), { recursive: true });
    const gatePush = spawnSync('git', ['push', 'origin', 'HEAD:refs/heads/gate-check'], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ELANOUS_CAPSULE_TYPECHECK: '' },
    });
    const gateFeedback = pushFeedback(hooks)?.message ?? '';
    const gatePushRejectedTypeError = gatePush.status !== 0
      && gateFeedback.startsWith('pre-push-tsc-red')
      && gateFeedback.includes('error TS2322');

    return {
      handed,
      passed,
      typecheckPassed,
      depsInstalled,
      feedbackKind: feedback?.message.split(' ')[0] ?? null,
      repeatedHanded,
      repeatedPassed,
      repeatedTypecheckPassed,
      concurrentAllOk,
      concurrentPassed,
      concurrentTypecheckPassed,
      afterCutHanded,
      afterCutClearedStale,
      afterCutPassed,
      afterCutTypecheckPassed,
      pregateRejectedTypeError,
      gatePushRejectedTypeError,
    };
  } finally {
    for (const k of Object.keys(opts.env)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const noRoomMissingDeps = await runHandOverCase({
    root: join(ctx.universeRoot, 'no-room-missing-deps'),
    env: { ELANOUS_CAPSULE_TYPECHECK: 'pregate' },
    rule: 'green',
    security: 'green',
    missingDeps: true,
    checkRepeatedAndPregate: true,
  });
  const noRoomSecurityRed = await runHandOverCase({
    root: join(ctx.universeRoot, 'no-room-security-red'),
    env: { ELANOUS_CAPSULE_TYPECHECK: 'pregate' },
    rule: 'green',
    security: 'red',
    missingDeps: true,
  });
  const noRoomRuleRed = await runHandOverCase({
    root: join(ctx.universeRoot, 'no-room-rule-red'),
    env: { ELANOUS_CAPSULE_TYPECHECK: 'pregate' },
    rule: 'red',
    security: 'green',
    missingDeps: true,
  });
  const roomMissingDeps = await runHandOverCase({
    root: join(ctx.universeRoot, 'room-missing-deps'),
    env: {},
    rule: 'green',
    security: 'green',
    missingDeps: true,
  });

  const got = { noRoomMissingDeps, noRoomSecurityRed, noRoomRuleRed, roomMissingDeps };
  const want = {
    noRoomMissingDeps: {
      handed: true,
      passed: false,
      typecheckPassed: false,
      depsInstalled: false,
      feedbackKind: null,
      repeatedHanded: true,
      repeatedPassed: false,
      repeatedTypecheckPassed: false,
      concurrentAllOk: true,
      concurrentPassed: false,
      concurrentTypecheckPassed: false,
      afterCutHanded: true,
      afterCutClearedStale: true,
      afterCutPassed: false,
      afterCutTypecheckPassed: false,
      pregateRejectedTypeError: true,
      gatePushRejectedTypeError: true,
    },
    noRoomSecurityRed: {
      handed: false,
      passed: false,
      typecheckPassed: false,
      depsInstalled: false,
      feedbackKind: 'security-result-refused',
    },
    noRoomRuleRed: {
      handed: false,
      passed: false,
      typecheckPassed: false,
      depsInstalled: false,
      feedbackKind: 'harvest-autopsy',
    },
    roomMissingDeps: {
      handed: false,
      passed: false,
      typecheckPassed: false,
      depsInstalled: false,
      feedbackKind: 'push-deps-install-failed',
    },
  };

  ctx.recorder.event('promise-kept-capsule-ship-typecheck-elsewhere', got);
  ctx.recorder.event('simkit.metric', {
    tasks: 4,
    completed: Number(JSON.stringify(got.noRoomMissingDeps) === JSON.stringify(want.noRoomMissingDeps))
      + Number(JSON.stringify(got.noRoomSecurityRed) === JSON.stringify(want.noRoomSecurityRed))
      + Number(JSON.stringify(got.noRoomRuleRed) === JSON.stringify(want.noRoomRuleRed))
      + Number(JSON.stringify(got.roomMissingDeps) === JSON.stringify(want.roomMissingDeps)),
    hints: 0,
    calls: 4,
  });

  return JSON.stringify(got) === JSON.stringify(want)
    ? { ok: true }
    : {
        ok: false,
        reason: 'capsule ship handover with missing deps did not skip deps install + typecheck across repeated/concurrent/post-cut runs while preserving security/rule gates and pregate typecheck',
        diff: JSON.stringify({ got, want }),
      };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-CAPSULE-SHIP-TYPECHECK-ELSEWHERE',
    title: 'Capsule handover skips typecheck and its deps install when ELANOUS_CAPSULE_TYPECHECK=pregate, while keeping security/rule gates and leaving typecheck for pregate',
    run,
  },
];
