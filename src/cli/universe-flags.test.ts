import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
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
  { name: 'mismatched state stamp stays fake', mismatched: true, expected: 'fake' },
  { name: 'explicit --test stays fake', rootFlag: '--test', expected: 'fake' },
  { name: 'explicit --test-state-dir stays fake', rootFlag: '--test-state-dir', expected: 'fake' },
] satisfies Array<{
  name: string; expected: string; env?: NodeJS.ProcessEnv; extra?: string; mismatched?: boolean; rootFlag?: string;
}>;

test.each(cases)('fleet implement CLI boot: $name', ({ expected, env, extra, mismatched, rootFlag }) => {
  const home = mkdtempSync(join(tmpdir(), 'capsule-universe-flags-'));
  const capsule = join(home, '.elanous-test');
  const savedArgv = process.argv;
  const savedEnv = process.env;
  const savedConfigDir = getElanousConfigDirOverride();
  const savedConfigSource = getElanousConfigDirOverrideSource();
  const savedTestRoot = getTestStateRoot();
  try {
    const rootArgs = rootFlag === '--test' ? [`--test=${capsule}`] : [rootFlag ?? '--config-dir', capsule];
    process.argv = [process.execPath, 'elanous', 'dev', '--implement', ...rootArgs, 'Fix fixture'];
    if (extra) process.argv.push(extra);
    process.env = {
      HOME: home, NODE_ENV: 'test',
      ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1',
      ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_STATE_DIR: mismatched ? join(home, 'other') : capsule,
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
