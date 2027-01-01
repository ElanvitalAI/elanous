// ── bun test preload — child processes see the PATH the test set (Node semantics) ──
//
// Why: in Bun (measured 1.3.12) `execFileSync`·`spawnSync`·`execSync`·`execFile`·`spawn`·`exec`
// and `Bun.spawn`/`Bun.spawnSync` called WITHOUT an `env` option look the command up on the
// PATH the process STARTED with — a later `process.env.PATH = \`${fakeBin}:…\`` is ignored.
// Node's documented default is `process.env` at call time. So a test that puts a fake `crontab`
// / `gh` / `git` / `kubectl` first on PATH and then calls code under test in-process ran the
// REAL binary (🅞 2026-09-27: a schedule test opened the operator's crontab · #21001).
//
// This preload restores only the PATH half of Node's default for tests: when a call passes no `env`
// and a test changed PATH, the child gets the startup env with the CURRENT PATH. Other env changes keep
// Bun's startup semantics (existing tests depend on them — a whole-env version broke 10 git tests). A call that passes its own `env` only
// gets the GitHub block added (github-block.ts). A test that mocks
// `node:child_process` itself still wins (its mock.module replaces this one for that file).
import { afterAll, afterEach, mock } from 'bun:test';
import * as real from 'node:child_process';
import { promisify } from 'node:util';
import { gitLocationWasCleared } from './preload-isolation.js';
import { pathOnlyEnv, withEnv } from './child-env-args.js';
import { BLOCKED_BIRTH_ENV, blockOwnEnv, takeGithubCalls } from './github-block.js';
import { isKnownGithubCaller } from './known-github-caller.js';

// Bun's default child env is the startup env; keep it for everything except a changed PATH. This copy is taken after
// preload-isolation.ts deleted the inherited Git location, so it is clean; the env Bun itself remembers is not.
const STARTUP_ENV: Readonly<Record<string, string | undefined>> = { ...process.env };
type Env = Readonly<Record<string, string | undefined>>;
/** For a call that passes no `env`: what it got before, with GitHub blocked. Bun's own spawn gives the birth env, node:child_process the
 *  current process.env (Bun 1.4.2: a test sets a variable, starts a child without `env`, and only the node form sees it). */
const childEnv = (otherwise: Env): Env => pathOnlyEnv(STARTUP_ENV, process.env, gitLocationWasCleared) ?? otherwise;
afterEach(() => { const calls = takeGithubCalls(); if (calls && !isKnownGithubCaller()) throw new Error(`TESTS-NEVER-CALL-GITHUB: ${calls}`); });
const SUBAGENT_SLOT_LEAK_PROBE_KEY = Symbol.for('elanous.subagentSlotLeakProbe');
afterAll(() => {
  const probe = (globalThis as Record<symbol, (() => { slots: number; queued: number; liveTasks: number }) | undefined>)[SUBAGENT_SLOT_LEAK_PROBE_KEY];
  if (!probe) return;
  const { slots, queued, liveTasks } = probe();
  if (slots > 0 || queued > 0 || liveTasks > 0) {
    throw new Error(
      `SUBAGENT-SLOT-LEAK: test file exited with remaining subagent slots ` +
      `(slots=${slots}, queued=${queued}, liveTasks=${liveTasks})`,
    );
  }
});
const withCurrentEnv = (args: readonly unknown[]): unknown[] => {
  return withEnv(args, childEnv(blockOwnEnv(process.env)), blockOwnEnv);
};

type AnyFn = (...args: any[]) => any;

const wrap = <F extends AnyFn>(fn: F): F => {
  const wrappedFn = ((...args: unknown[]) => fn(...withCurrentEnv(args))) as F;
  // This is still the real transport, not a fake; let the test-write guard follow it.
  Object.defineProperty(wrappedFn, Symbol.for('elanous.test.real-child-transport'), { value: fn });
  // execFile/exec carry Bun's custom promisify adapter, which returns { stdout, stderr }.
  // Without it, promisify(execFile) resolves to stdout alone and gitAsync loses the diff.
  const custom = (fn as F & { [promisify.custom]?: AnyFn })[promisify.custom];
  if (custom) {
    (wrappedFn as F & { [promisify.custom]?: AnyFn })[promisify.custom] =
      (...args: unknown[]) => custom(...withCurrentEnv(args));
  }
  return wrappedFn;
};

const wrapped = {
  execFileSync: wrap(real.execFileSync), spawnSync: wrap(real.spawnSync), execSync: wrap(real.execSync),
  execFile: wrap(real.execFile), spawn: wrap(real.spawn), exec: wrap(real.exec),
};
const replacement = () => ({ ...real, ...wrapped, default: { ...real, ...wrapped } });
mock.module('node:child_process', replacement);
mock.module('child_process', replacement);

// Bun's own spawn: (cmd[], options?) or ({ cmd, ...options }).
const bun = Bun as unknown as { spawn: AnyFn; spawnSync: AnyFn };
for (const name of ['spawn', 'spawnSync'] as const) {
  const original = bun[name].bind(Bun);
  bun[name] = (first: unknown, options?: Record<string, unknown>) => {
    if (first && typeof first === 'object' && !Array.isArray(first)) {
      const spec = first as Record<string, unknown>;
      return original({ ...spec, env: spec.env === undefined ? childEnv(BLOCKED_BIRTH_ENV) : blockOwnEnv(spec.env as Env) });
    }
    return original(first, { ...(options ?? {}), env: options?.env === undefined ? childEnv(BLOCKED_BIRTH_ENV) : blockOwnEnv(options.env as Env) });
  };
}
