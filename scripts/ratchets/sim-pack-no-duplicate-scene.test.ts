// always-ratchets.yaml includes this check in light pregate, RES and train.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse } from 'yaml';
import { runGitCommand } from '../../src/git-fs/runner.js';
import { formatDupResolution, resolveDupScenes } from '../../src/ux-sim/sim-world/pack-dup-resolve.js';
import { simPackRefusals } from '../../src/ux-sim/sim-world/pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../../src/ux-sim/sim-world/world-registry.js';

const repo = resolve(import.meta.dir, '../..');
const policy = parse(readFileSync(resolve(repo, 'graphs/policies/pregate-light.yaml'), 'utf8'));

test('changed sim registrations have a single owner across all packs', () => {
  const git = (...args: string[]) => {
    const result = runGitCommand(repo, args);
    if (result.status !== 0) throw new Error(result.stderr || 'Cannot resolve sim pack changes');
    return result.stdout;
  };
  const ref = process.env.ELANOUS_GATE_BASE_SHA || process.env.RATCHET_BASE_REF || 'origin/main';
  const base = git('merge-base', ref, 'HEAD').trim();
  const scope = dirname(DEFAULT_SIM_WORLD_PACK_ROOT);
  const paths = [
    git('diff', '--no-renames', '--name-only', '-z', base, '--', scope),
    git('ls-files', '--others', '--exclude-standard', '-z', '--', scope),
  ].flatMap(raw => raw.split('\0')).filter(file => /\.(yaml|json|ts)$/u.test(file));
  if (!paths.length) return;
  const changed = new Set(paths.map(file => resolve(repo, file)));
  // ONE-BAD-ROW-KEEPS-ITS-WORLD: a row that the loader refuses never lands (two expect files that name one scene passed here on 12-28).
  expect(simPackRefusals(DEFAULT_SIM_WORLD_PACK_ROOT, changed)).toEqual([]);
  // SIM-DUP-SCENE-DRAFT-SUPERSEDE: each line names the verdict the repair lane acts on (drop-registration · supersede · rename)
  expect(resolveDupScenes(DEFAULT_SIM_WORLD_PACK_ROOT, changed).map(formatDupResolution)).toEqual([]);
}, policy.ratchet.per_test_timeout_sec * 1000);
