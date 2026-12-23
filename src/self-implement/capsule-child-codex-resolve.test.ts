import type { SpawnSyncOptions } from 'node:child_process';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BRAIN_NAMES, RELAY_PIN_NAMES } from '../worker/fleet-capsule-brain.js';
import type { HeadlessGoalLoopPtyOptions } from './headless-elanous-driver.js';
import { defaultSeams } from './seams.js';

// ELANOUS_PAID_FALLBACK rides with the brain; a fleet host exports it, so the fixture starts without it.
const brainAndSimKeys = [...BRAIN_NAMES, ...RELAY_PIN_NAMES, 'ELANOUS_PAID_FALLBACK', 'ELANOUS_SIM_UNIVERSE', 'ELANOUS_UX_SIM_RUN_ID'];

test('the fleet implement child receives the derived capsule root in either transport', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'fleet-implement-scope-'));
  const configDir = join(cwd, '.elanous-test');
  mkdirSync(configDir);
  const saved = Object.fromEntries([...brainAndSimKeys, 'ELANOUS_HARNESS_ENTRANCE', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY',
    'CODEX_HOME', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM'].map(key => [key, process.env[key]]));
  for (const key of brainAndSimKeys) delete process.env[key];
  process.env.ELANOUS_HARNESS_ENTRANCE = 'fleet-child-harness';
  process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
  process.env.ELANOUS_LLM_MODE = 'real';
  process.env.ELANOUS_TEST_FAKE_LLM = '1';
  process.env.ELANOUS_LLM_PROVIDER = 'openai-codex';
  process.env.CODEX_HOME = join(cwd, 'parent-codex');
  // The access-only flag is not a credential: the host mirror must be readable (CAPSULE-LIVE-BRAIN-PARITY).
  mkdirSync(join(cwd, 'parent-codex'));
  writeFileSync(join(cwd, 'parent-codex', 'auth.json'), JSON.stringify({ version: 1, providers: {
    'openai-codex': { authMode: 'chatgpt', accountUuid: 'fixture-account', tokens: { accessToken: 'fixture-access',
      refreshToken: '', refresh_token: '', expiresAt: Date.now() + 86_400_000 } },
  } }));
  process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = join(cwd, 'parent-mirror', 'auth.json');
  try {
    const scopes: unknown[] = [];
    const seams = defaultSeams({
      configDir, stateDir: configDir, ptyAvailable: () => true,
      runHeadlessGoalLoopPty: async ({ stateDir, stateDirSource, childEnv }) => {
        scopes.push({ root: stateDir, source: stateDirSource, childEnv });
        throw new Error('PTY unavailable');
      },
      spawnSync: ((_command: string, _argv: string[], options: SpawnSyncOptions) => {
        scopes.push({ root: options.env?.ELANOUS_STATE_DIR, source: options.env?.ELANOUS_STATE_DIR_SOURCE,
          home: options.env?.CODEX_HOME, mirrorOverride: options.env?.ELANOUS_REMOTE_CODEX_MIRROR_PATH });
        return { status: 0, stdout: 'GOAL-COMPLETE', stderr: '' };
      }) as unknown as NonNullable<Parameters<typeof defaultSeams>[0]>['spawnSync'],
    });
    await seams.implement({ cwd, feature: 'Fixture implement goal', runId: 'fixture-capsule-implement' });
    expect(scopes).toEqual([
      { root: configDir, source: 'derived', childEnv: {
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
        ELANOUS_IMPLEMENT_TURN_OPTIONS: '{}',
        ELANOUS_LLM_PROVIDER: 'openai-codex',
        ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
        ELANOUS_LLM_MODE: 'real',
        ELANOUS_TEST_FAKE_LLM: '1',
      } },
      { root: configDir, source: 'derived', home: undefined, mirrorOverride: undefined },
    ]);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(cwd, { recursive: true, force: true });
  }
});

const relay = {
  ELANOUS_LLM_MODEL: 'hq:fixture',
  ELANOUS_LLM_PROVIDER: 'auto',
  ELANOUS_BRAIN_RELAY_URL: 'https://relay.invalid',
  ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fixture:fallback',
};

const { ELANOUS_BRAIN_RELAY_URL, ...withoutUrl } = relay;
const cases = [
  { name: 'different environment root', env: relay, stamp: 'other', derived: false, mode: 'fake' },
  { name: 'linked environment root', env: relay, stamp: 'linked', derived: true, mode: 'default' },
  { name: 'relay', env: relay, derived: true, mode: 'default' },
  { name: 'missing relay URL', env: withoutUrl, derived: false, mode: 'fake' },
  // The access-only flag alone names no credential, and a sim never restores the derived root.
  { name: 'Codex access only', env: { ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1' }, derived: false, mode: 'fake' },
  { name: 'sim with relay', env: { ...relay, ELANOUS_SIM_UNIVERSE: '1' }, derived: false, mode: 'fake' },
  { name: 'UX sim with relay', env: { ...relay, ELANOUS_UX_SIM_RUN_ID: 'fixture' }, derived: false, mode: 'fake' },
];

test.each(cases)('fleet implement PTY boot %p', async ({ env, stamp, derived, mode }) => {
  const cwd = mkdtempSync(join(tmpdir(), 'fleet-pty-boot-'));
  const configDir = join(cwd, '.elanous-test');
  const saved = process.env;
  try {
    mkdirSync(configDir);
    const checkout = join(cwd, 'checkout');
    symlinkSync(cwd, checkout, 'dir');
    const linkedRoot = join(checkout, '.elanous-test');
    process.env = { ...saved, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' };
    delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    delete process.env.ELANOUS_LLM_MODE;
    delete process.env.ELANOUS_TEST_FAKE_LLM;
    for (const key of brainAndSimKeys) delete process.env[key];
    Object.assign(process.env, env);
    const stateOptions = stamp ? {} : { stateDir: linkedRoot };
    if (stamp) {
      const otherRoot = join(cwd, 'other', '.elanous-test');
      if (stamp === 'other') mkdirSync(otherRoot, { recursive: true });
      process.env.ELANOUS_STATE_DIR = stamp === 'other' ? otherRoot : linkedRoot;
    }
    const launches: HeadlessGoalLoopPtyOptions[] = [];
    const seams = defaultSeams({
      configDir, ...stateOptions, ptyAvailable: () => true,
      runHeadlessGoalLoopPty: async opts => {
        launches.push(opts);
        return { ok: true, reachedCompletion: true, transcript: '', toolCalls: 1,
          timedOut: false, exitReason: 'child-exit', exitCode: 0, ptyId: 'fixture' };
      },
    });
    await seams.implement({ cwd, feature: 'Fixture implement goal', runId: 'fixture-relay' });
    expect(launches).toHaveLength(1);
    const { childEnv, stateDir, stateDirSource } = launches[0]!;
    expect(stateDir).toBe(derived ? configDir : stateOptions.stateDir);
    expect(stateDirSource).toBe(derived ? 'derived' : undefined);
    // A clean login shell supplies none of the parent's brain or provenance.
    const boot = Bun.spawnSync([process.execPath, '-e', `
      import { applyCliUniverseFlags } from './src/cli/universe-flags.ts';
      process.argv = [process.execPath, 'elanous', '--config-dir', ${JSON.stringify(linkedRoot)}];
      applyCliUniverseFlags();
      console.log(process.env.ELANOUS_LLM_MODE ?? 'default');
    `], {
      cwd: join(import.meta.dir, '../..'),
      env: { HOME: cwd, NODE_ENV: 'test', ...childEnv, ELANOUS_STATE_DIR: stateDir,
        ...(stateDirSource ? { ELANOUS_STATE_DIR_SOURCE: stateDirSource } : {}) },
    });
    expect(boot.exitCode, boot.stderr.toString()).toBe(0);
    expect(boot.stdout.toString().trim()).toBe(mode);
    expect({ ...childEnv } as Record<string, unknown>).toEqual({
      ELANOUS_IMPLEMENT_TURN_OPTIONS: '{}',
      ...(derived ? { ...env, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness' } : {}),
    });
  } finally {
    process.env = saved;
    rmSync(cwd, { recursive: true, force: true });
  }
});
