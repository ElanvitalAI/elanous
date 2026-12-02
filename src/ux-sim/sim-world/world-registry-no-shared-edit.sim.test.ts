// SIM-WORLD-REGISTRY-NO-SHARED-EDIT@0.4.13 E4 proof:
// Adding two new worlds in concurrent PRs requires ZERO shared-file edits and produces ZERO git merge conflicts.
import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSimWorldExpectTable } from './expect.js';
import { readSimWorldExpectTable } from './expect-load.js';
import { isReservedSimWorldId, runSimWorlds, simWorldReplayOptions } from './kernel.js';
import { SIM_WORLD_IDS } from './types.js';
import { discoverSimWorldIds, isValidSimWorldId } from './world-registry.js';

const EXAMPLE = 'src/ux-sim/sim-world/example-scenarios.ts';
const GREEN = { expect: 'green', greenSince: '2026-12-01', reason: 'world-registry E4' } as const;

const roots: string[] = [];
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=sim-hand', '-c', 'user.email=sim@example.test', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

describe('SIM-WORLD-REGISTRY-NO-SHARED-EDIT: directory-discovery world registry', () => {
  test('E4: two concurrent world PRs touch zero shared files, merge with zero conflicts, and execute via `worldId: all`', async () => {
    const repo = scratch('sim-world-reg-git-');
    const stateRoot = scratch('sim-world-reg-state-');
    const worldsDir = join(repo, 'src', 'ux-sim', 'worlds');
    mkdirSync(join(worldsDir, 'expect'), { recursive: true });

    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(
      join(worldsDir, 'sim-world-alpha.yaml'),
      `schema: 1\nworld: alpha\nscenarios:\n  - { id: K01, module: ${EXAMPLE} }\n`,
    );
    writeFileSync(
      join(worldsDir, 'expect', 'alpha.json'),
      `${JSON.stringify({ schema: 1, entries: { 'alpha/K01': GREEN } }, null, 2)}\n`,
    );
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'base: alpha world');
    const baseSha = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'update-ref', 'refs/remotes/origin/main', baseSha);

    // Concurrent PR #1: adds world `beta` using ONLY its own pack + expect fragment.
    git(repo, 'checkout', '-q', '-b', 'pr-world-beta', 'main');
    writeFileSync(
      join(worldsDir, 'sim-world-beta.yaml'),
      `schema: 1\nworld: beta\nscenarios:\n  - { id: K11, module: ${EXAMPLE} }\n`,
    );
    writeFileSync(
      join(worldsDir, 'expect', 'beta.json'),
      `${JSON.stringify({ schema: 1, entries: { 'beta/K11': GREEN } }, null, 2)}\n`,
    );
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'feat(sim): add beta world');
    const betaFiles = git(repo, 'diff', '--name-only', 'main..pr-world-beta').split('\n').sort();

    // Concurrent PR #2 from the SAME base commit: adds world `gamma` using ONLY its own pack + expect fragment.
    git(repo, 'checkout', '-q', '-b', 'pr-world-gamma', 'main');
    writeFileSync(
      join(worldsDir, 'sim-world-gamma.yaml'),
      `schema: 1\nworld: gamma\nscenarios:\n  - { id: K12, module: ${EXAMPLE} }\n`,
    );
    writeFileSync(
      join(worldsDir, 'expect', 'gamma.json'),
      `${JSON.stringify({ schema: 1, entries: { 'gamma/K12': GREEN } }, null, 2)}\n`,
    );
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'feat(sim): add gamma world');
    const gammaFiles = git(repo, 'diff', '--name-only', 'main..pr-world-gamma').split('\n').sort();

    // Zero overlap between PRs, zero shared files touched.
    expect(betaFiles).toEqual(['src/ux-sim/worlds/expect/beta.json', 'src/ux-sim/worlds/sim-world-beta.yaml']);
    expect(gammaFiles).toEqual(['src/ux-sim/worlds/expect/gamma.json', 'src/ux-sim/worlds/sim-world-gamma.yaml']);
    expect(betaFiles.filter((file) => gammaFiles.includes(file))).toEqual([]);

    // Merge both PRs onto main sequentially — zero merge conflicts.
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '--no-ff', '-q', 'pr-world-beta', '-m', 'merge pr-world-beta');
    git(repo, 'merge', '--no-ff', '-q', 'pr-world-gamma', '-m', 'merge pr-world-gamma');
    expect(git(repo, 'status', '--porcelain')).toBe('');

    // Directory discovery registers alpha, beta, gamma automatically.
    expect(discoverSimWorldIds(worldsDir)).toEqual(['alpha', 'beta', 'gamma']);
    expect([
      isReservedSimWorldId('alpha', worldsDir),
      isReservedSimWorldId('beta', worldsDir),
      isReservedSimWorldId('gamma', worldsDir),
      isReservedSimWorldId('all', worldsDir),
      isReservedSimWorldId('unregistered', worldsDir),
    ]).toEqual([true, true, true, true, false]);

    // Fragment expectation table resolves all three worlds with zero shared sim-world-expect.json.
    const table = readSimWorldExpectTable(join(worldsDir, 'sim-world-expect.json'));
    expect(Object.keys(table.entries).sort()).toEqual(['alpha/K01', 'beta/K11', 'gamma/K12']);

    // Kernel `worldId: 'all'` discovers and executes all three worlds and passes.
    const summary = await runSimWorlds({
      worldId: 'all',
      seed: 1,
      engine: 'legacy',
      only: null,
      expectBaseFile: null,
      stateRoot,
      runId: 'two-pr-merge-e4',
      packRoot: worldsDir,
      isolate: 'inline',
      mainRefRoot: repo,
    });
    expect([summary.ok, summary.worlds, summary.counts.pass]).toEqual([true, ['alpha', 'beta', 'gamma'], 3]);
    expect(summary.scenarios.map((row) => `${row.world}/${row.scenario}:${row.verdict}`)).toEqual([
      'alpha/K01:pass',
      'beta/K11:pass',
      'gamma/K12:pass',
    ]);

    // Replay restores the discovered 3-world list cleanly.
    const replayOpts = simWorldReplayOptions(stateRoot, 'two-pr-merge-e4', worldsDir);
    expect(replayOpts.worlds).toEqual(['alpha', 'beta', 'gamma']);
    const replayed = await runSimWorlds({
      ...replayOpts,
      stateRoot,
      runId: 'two-pr-merge-e4-replay',
      packRoot: worldsDir,
      isolate: 'inline',
      mainRefRoot: repo,
      replayOf: 'two-pr-merge-e4',
    });
    expect([replayed.ok, replayed.replay]).toEqual([true, { of: 'two-pr-merge-e4', mismatches: [] }]);
  });

  test('sharded packs (`packs/<world>/*.yaml` + `expect/<world>/*.json`) self-register without monolithic files', async () => {
    const worldsDir = scratch('sim-world-reg-shard-');
    const stateRoot = scratch('sim-world-reg-shard-state-');
    mkdirSync(join(worldsDir, 'packs', 'delta'), { recursive: true });
    mkdirSync(join(worldsDir, 'expect', 'delta'), { recursive: true });

    writeFileSync(
      join(worldsDir, 'packs', 'delta', 'graph-part.yaml'),
      `schema: 1\nworld: delta\nscenarios:\n  - { id: K04, module: ${EXAMPLE} }\n`,
    );
    writeFileSync(
      join(worldsDir, 'expect', 'delta', 'graph-part.json'),
      `${JSON.stringify({ schema: 1, entries: { 'delta/K04@graph': GREEN } }, null, 2)}\n`,
    );

    expect(discoverSimWorldIds(worldsDir)).toEqual(['delta']);
    expect(isReservedSimWorldId('delta', worldsDir)).toBe(true);

    const summary = await runSimWorlds({
      worldId: 'all',
      seed: 1,
      engine: 'graph',
      only: null,
      expectBaseFile: null,
      stateRoot,
      runId: 'shard-only-delta',
      packRoot: worldsDir,
      isolate: 'inline',
    });
    expect([summary.ok, summary.worlds, summary.scenarios.map((row) => `${row.world}/${row.scenario}:${row.verdict}`)]).toEqual([
      true,
      ['delta'],
      ['delta/K04:pass'],
    ]);
  });

  test('fail-closed: ignores non-pack files and `all`, rejects unregistered world prefixes in expect tables', () => {
    const worldsDir = scratch('sim-world-reg-failclosed-');
    mkdirSync(join(worldsDir, 'expect'), { recursive: true });
    writeFileSync(join(worldsDir, 'secret-export-import.yaml'), 'schema: 1\n');
    writeFileSync(join(worldsDir, 'sim-world-all.yaml'), 'schema: 1\nworld: all\nscenarios: []\n');
    writeFileSync(join(worldsDir, 'sim-world-BadCaps.yaml'), 'schema: 1\nworld: BadCaps\nscenarios: []\n');
    writeFileSync(join(worldsDir, 'expect', 'ghost.json'), JSON.stringify({ schema: 1, entries: { 'ghost/G01': GREEN } }));

    expect(discoverSimWorldIds(worldsDir)).toEqual([]);
    expect([isValidSimWorldId('all'), isValidSimWorldId('BadCaps'), isValidSimWorldId('valid-world-2')]).toEqual([false, false, true]);
    expect(() => parseSimWorldExpectTable(JSON.stringify({ schema: 1, entries: { 'nope/M01': GREEN } }))).toThrow(
      'sim-world expect key is invalid: nope/M01',
    );
    expect(() => parseSimWorldExpectTable(JSON.stringify({ schema: 1, entries: { 'all/A01': GREEN } }))).toThrow(
      'sim-world expect key is invalid: all/A01',
    );
    expect(() => readSimWorldExpectTable(join(worldsDir, 'sim-world-expect.json'))).toThrow(
      'sim-world expect key is invalid: ghost/G01',
    );
    expect([...SIM_WORLD_IDS]).toEqual([...discoverSimWorldIds()]);
  });
});
