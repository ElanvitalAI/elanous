import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';
import { applyCliUniverseFlags } from './universe-flags.js';

const cases = [
  { name: 'derived capsule defaults to real', expected: 'real (default)' },
  { name: 'derived capsule preserves inherited real', env: { ELANOUS_LLM_MODE: 'real' }, expected: 'real' },
  { name: 'derived capsule preserves inherited fake', env: { ELANOUS_LLM_MODE: 'fake' }, expected: 'fake' },
  { name: 'forced fake wins in a derived capsule', env: { ELANOUS_TEST_FAKE_LLM: '1' }, extra: '--real-llm', expected: 'fake' },
  { name: 'hand-entered config root stays fake', env: { ELANOUS_STATE_DIR_SOURCE: undefined, ELANOUS_STATE_DIR: undefined }, extra: '--real-llm', expected: 'fake' },
  { name: 'derived non-fleet test child stays fake', env: { ELANOUS_HARNESS_ENTRANCE: undefined }, extra: '--real-llm', expected: 'fake' },
  { name: 'sim stays fake with a derived capsule stamp', env: { ELANOUS_SIM_UNIVERSE: '1' }, extra: '--real-llm', expected: 'fake' },
  { name: 'symlinked parent reaches the same capsule', linked: true, expected: 'real (default)' },
  { name: 'explicit fake wins through the link', linked: true, extra: '--fake-llm', expected: 'fake' },
  { name: 'mismatched state stamp stays fake', mismatched: true, expected: 'fake' },
  { name: 'explicit --test stays fake', rootFlag: '--test', expected: 'fake' },
  { name: 'explicit --test-state-dir stays fake', rootFlag: '--test-state-dir', expected: 'fake' },
  { name: 'HQ relay brain is live without the codex flag', env: { ELANOUS_REMOTE_CODEX_ACCESS_ONLY: undefined, ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_BRAIN_RELAY_URL: 'http://relay.invalid:1' }, expected: 'real (default)' },
  { name: 'HQ relay ref without a relay URL stays fake', env: { ELANOUS_REMOTE_CODEX_ACCESS_ONLY: undefined, ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_BRAIN_RELAY_URL: undefined }, expected: 'fake' },
] satisfies Array<{
  name: string; expected: string; env?: NodeJS.ProcessEnv; extra?: string; mismatched?: boolean; linked?: boolean; rootFlag?: string;
}>;

test.each(cases)('fleet implement CLI boot: $name', ({ expected, env, extra, mismatched, linked, rootFlag }) => {
  const home = mkdtempSync(join(tmpdir(), 'capsule-universe-flags-'));
  const capsule = join(home, '.elanous-test');
  const savedArgv = process.argv;
  const savedEnv = process.env;
  const savedConfigDir = getElanousConfigDirOverride();
  const savedConfigSource = getElanousConfigDirOverrideSource();
  const savedTestRoot = getTestStateRoot();
  try {
    const stamp = join(home, 'checkout', '.elanous-test');
    if (linked || mismatched) {
      mkdirSync(capsule);
      if (linked) symlinkSync(home, join(home, 'checkout'), 'dir');
      else mkdirSync(stamp, { recursive: true });
    }
    const rootArgs = rootFlag === '--test' ? [`--test=${capsule}`] : [rootFlag ?? '--config-dir', capsule];
    process.argv = [process.execPath, 'elanous', 'dev', '--implement', ...rootArgs, 'Fix fixture'];
    if (extra) process.argv.push(extra);
    process.env = {
      HOME: home, NODE_ENV: 'test',
      ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
      ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_BRAIN_RELAY_URL: 'http://relay.invalid:1',
      ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_STATE_DIR: linked || mismatched ? stamp : capsule,
      ...env,
    };
    resetElanousConfigDir();
    setTestStateRoot(null);
    applyCliUniverseFlags();
    expect(process.env.ELANOUS_LLM_MODE ?? 'real (default)').toBe(expected);
  } finally {
    process.argv = savedArgv;
    process.env = savedEnv;
    setTestStateRoot(savedTestRoot ?? null);
    if (savedConfigDir === undefined) resetElanousConfigDir();
    else setElanousConfigDir(savedConfigDir, savedConfigSource);
    rmSync(home, { recursive: true, force: true });
  }
});

test('fleet child keeps an absent brain fake despite an explicit real flag', () => {
  const home = mkdtempSync(join(tmpdir(), 'capsule-universe-flags-real-'));
  const capsule = join(home, '.elanous-test');
  mkdirSync(capsule, { recursive: true });
  const savedArgv = process.argv;
  const savedEnv = process.env;
  const savedConfigDir = getElanousConfigDirOverride();
  const savedConfigSource = getElanousConfigDirOverrideSource();
  const savedTestRoot = getTestStateRoot();
  try {
    process.argv = [process.execPath, 'agent', '--config-dir', capsule, '--real-llm'];
    process.env = {
      HOME: home, NODE_ENV: 'test', ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
      ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_STATE_DIR: capsule,
      ELANOUS_LLM_MODEL: undefined, ELANOUS_BRAIN_RELAY_URL: undefined,
    };
    resetElanousConfigDir();
    setTestStateRoot(null);
    applyCliUniverseFlags();
    expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
  } finally {
    process.argv = savedArgv;
    process.env = savedEnv;
    setTestStateRoot(savedTestRoot ?? null);
    if (savedConfigDir === undefined) resetElanousConfigDir();
    else setElanousConfigDir(savedConfigDir, savedConfigSource);
    rmSync(home, { recursive: true, force: true });
  }
});

test('only the isolated birthday scene bypasses the inherited production dispatch guard', () => {
  const home = mkdtempSync(join(tmpdir(), 'birthday-universe-'));
  const savedArgv = process.argv, savedEnv = process.env;
  const savedConfigDir = getElanousConfigDirOverride(), savedConfigSource = getElanousConfigDirOverrideSource();
  const savedTestRoot = getTestStateRoot();
  const scene = 'SIX-WAYS-ASKED-GRANDMOTHER-IS-SEVENTY';
  const command = ['sim', 'world', 'run', 'fleet', '--seed', '1'];
  const cases = [
    { args: [`--test=${home}`, ...command, '--only', scene], allowed: true },
    { args: ['--test-state-dir', home, ...command, `--only=${scene}`], allowed: true },
    { args: [`--test=${home}`, ...command, '--only', scene, '--real-llm'], allowed: true },
    { args: [`--test=${home}`, ...command, '--only', scene, '--test-live-llm'], allowed: false },
    { args: [`--test=${home}`, ...command, '--only', scene, '--only', 'OTHER'], allowed: false },
    { args: [`--test=${home}`, ...command, '--', '--only', scene], allowed: false },
    { args: [`--test=${home}`, ...command, '--only', 'OTHER'], allowed: false },
    { args: [`--test=${home}`, 'dev', '--help'], allowed: false },
    { args: ['--config-dir', home, ...command, '--only', scene, '--fake-llm'], allowed: false },
  ];
  try {
    for (const { args, allowed } of cases) {
      resetElanousConfigDir(); setTestStateRoot(null);
      process.argv = [process.execPath, 'elanous', ...args];
      process.env = { HOME: home, NODE_ENV: 'test', ELANOUS_CAPSULE_PROD_DISPATCH: '1',
        ELANOUS_LLM_MODEL: 'hq:agy', ELANOUS_BRAIN_RELAY_URL: 'http://relay.invalid:1' };
      if (allowed) {
        expect(() => applyCliUniverseFlags()).not.toThrow();
        expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
        expect(process.env.ELANOUS_CAPSULE_PROD_DISPATCH).toBe('1');
      } else expect(() => applyCliUniverseFlags()).toThrow(/production capsule refused/);
    }
  } finally {
    process.argv = savedArgv; process.env = savedEnv; setTestStateRoot(savedTestRoot ?? null);
    if (savedConfigDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(savedConfigDir, savedConfigSource);
    rmSync(home, { recursive: true, force: true });
  }
});
