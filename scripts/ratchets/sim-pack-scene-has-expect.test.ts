// JUDGE-UP-SCENE-RED-0-4-22: always-ratchets.yaml includes this check in light pregate, RES and train (scripts/ratchets/*.test.ts).
// A pack scene the PR adds or changes must ship its expect entry — without one the sim run grades it `unlisted` (RED) whatever it
// does, and the judge refuses its cell every round (#48481 · JUDGE-SIGN-ORDER-REASON-CODE).
import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGitCommand } from '../../src/git-fs/runner.js';
import { expectedSceneKeys, packScenesWithoutExpect } from '../../src/ux-sim/sim-world/pack-expect-check.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../../src/ux-sim/sim-world/world-registry.js';

const repo = resolve(import.meta.dir, '../..');
const policy = parse(readFileSync(resolve(repo, 'graphs/policies/pregate-light.yaml'), 'utf8'));

test('changed sim pack scenes carry an expect entry', () => {
  const git = (...args: string[]) => {
    const result = runGitCommand(repo, args);
    if (result.status !== 0) throw new Error(result.stderr || 'Cannot resolve sim pack changes');
    return result.stdout;
  };
  const ref = process.env.ELANOUS_GATE_BASE_SHA || process.env.RATCHET_BASE_REF || 'origin/main';
  const base = git('merge-base', ref, 'HEAD').trim();
  const packs = [
    git('diff', '--no-renames', '--name-only', '--diff-filter=AM', '-z', base, '--', join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs')),
    git('ls-files', '--others', '--exclude-standard', '-z', '--', join(DEFAULT_SIM_WORLD_PACK_ROOT, 'packs')),
  ].flatMap(raw => raw.split('\0')).filter(file => /\.ya?ml$/u.test(file)).map(file => resolve(repo, file)).filter(existsSync);
  if (!packs.length) return;
  const expectRoot = join(DEFAULT_SIM_WORLD_PACK_ROOT, 'expect');
  expect(packScenesWithoutExpect(packs, expectedSceneKeys(expectRoot))).toEqual([]);
}, policy.ratchet.per_test_timeout_sec * 1000);
