// RAIL-REGULAR-DOWNGRADE (P0 · 12-17 09:05Z scene) — the regular rail's automatic main target (pin-repo) behind the installed build is
// refused under the lock: one ledger row «old target refused» · no pin · no install · rc RAIL_OLD_TARGET_RC. An explicit --pin (a
// person's rollback) and an unknown installed commit keep the old path.
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { olderThanInstalled, RAIL_OLD_TARGET_RC, railLedgerRun } from './rail-ledger-cli.js';
import { DESIRED_FILENAME, pinDesiredSha, readDesiredRecord } from '../kit/stage-ledger/rail-desired.js';
import { liveRailProjection } from '../kit/stage-ledger/rail-live.js';

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.local', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.local' };
function repoWithTwoCommits(dir: string): { repo: string; older: string; newer: string } {
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
  const commit = (body: string): string => {
    writeFileSync(join(repo, 'a.txt'), body);
    execFileSync('git', ['-C', repo, 'add', '.'], { env: gitEnv });
    execFileSync('git', ['-C', repo, 'commit', '-q', '-m', body], { env: gitEnv });
    return execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  };
  const older = commit('a775a98d (17:33)\n');
  const newer = commit('27068ef4 (08:46Z)\n');
  return { repo, older, newer };
}

describe('RAIL-REGULAR-DOWNGRADE · an older main target never installs over a newer build', () => {
  test('olderThanInstalled: strict ancestor only · same / unknown / git error = not older', () => {
    const anc = (a: string, b: string) => a === 'aaaaaaa' && b === 'bbbbbbbbbbbb';
    expect(olderThanInstalled('aaaaaaa', 'bbbbbbbbbbbb', anc)).toBe(true);
    expect(olderThanInstalled('bbbbbbbbbbbb', 'bbbbbbb', () => true)).toBe(false); // same commit (abbreviated record)
    expect(olderThanInstalled('aaaaaaa', 'unknown', () => true)).toBe(false);
    expect(olderThanInstalled('aaaaaaa', null, () => true)).toBe(false);
    expect(olderThanInstalled('aaaaaaa', 'bbbbbbbbbbbb', () => false)).toBe(false);
  });

  test('scene 12-17 09:05Z: regular2h pin-repo main a775 behind installed 2706 → refused row · DESIRED kept · nothing installed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rail-downgrade-'));
    const stateRoot = mkdtempSync(join(tmpdir(), 'rail-downgrade-state-'));
    try {
      const { repo, older, newer } = repoWithTwoCommits(dir);
      execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', older]);
      const railDir = join(dir, 'rail');
      expect(pinDesiredSha({ railDir, sha: newer, by: 'OP' }).ok).toBe(true);
      let spawned = 0; const errs: string[] = [];
      const rc = await railLedgerRun(['zsh', 'rail-now.sh'], {
        stateRoot, env: { ELANOUS_ACTOR: 'cron:rail-regular-2h', ELANOUS_WHY: 'regular2h: 정규 2시간 레일' },
        err: l => errs.push(l), spawn: () => { spawned++; return 0; }, installedCommit: () => newer,
      }, { railDir, pinRepo: repo, rollbackOnFail: true });
      expect(rc).toBe(RAIL_OLD_TARGET_RC);
      expect(spawned).toBe(0);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(newer);
      expect(errs.at(-1)).toContain('old target refused');
      const last = liveRailProjection({}, stateRoot).entries.at(-1) as unknown as Record<string, unknown>;
      expect(JSON.stringify(last)).toContain('old target refused');
      expect(JSON.stringify(last)).toContain(String(RAIL_OLD_TARGET_RC));

      // main moves past the installed build → the next rail installs (the guard never blocks a newer main)
      execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', newer]);
      const rcNext = await railLedgerRun(['zsh', 'rail-now.sh'], {
        stateRoot, env: { ELANOUS_ACTOR: 'cron:rail-regular-2h', ELANOUS_WHY: 'regular2h' },
        err: l => errs.push(l), spawn: () => { spawned++; return 0; }, installedCommit: () => older,
      }, { railDir, pinRepo: repo, rollbackOnFail: true });
      expect(rcNext).toBe(0);
      expect(spawned).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(stateRoot, { recursive: true, force: true }); }
  });

  test('ancestry lookup failure refuses install and preserves DESIRED', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rail-ancestry-fail-'));
    const stateRoot = mkdtempSync(join(tmpdir(), 'rail-ancestry-state-'));
    try {
      const { repo, older, newer } = repoWithTwoCommits(dir);
      execFileSync('git', ['-C', repo, 'update-ref', 'refs/remotes/origin/main', older]);
      const railDir = join(dir, 'rail');
      expect(pinDesiredSha({ railDir, sha: newer, by: 'OP' }).ok).toBe(true);
      let spawned = 0; const errs: string[] = [];
      const rc = await railLedgerRun(['unused'], {
        stateRoot, env: { ELANOUS_ACTOR: 'test' }, err: l => errs.push(l),
        spawn: () => { spawned++; return 0; }, installedCommit: () => 'f'.repeat(40),
      }, { railDir, pinRepo: repo });
      expect(rc).toBe(2);
      expect(spawned).toBe(0);
      expect(readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha).toBe(newer);
      expect(errs.at(-1)).toContain('failed to check installed commit ancestry');
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(stateRoot, { recursive: true, force: true }); }
  });

  test('an explicit --pin of an older sha (a person\'s rollback) is not refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rail-downgrade-pin-'));
    const stateRoot = mkdtempSync(join(tmpdir(), 'rail-downgrade-pin-state-'));
    try {
      const { repo, older, newer } = repoWithTwoCommits(dir);
      let spawned = 0;
      const rc = await railLedgerRun(['zsh', 'rail-now.sh'], {
        stateRoot, env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rollback' }, err: () => {}, spawn: () => { spawned++; return 0; }, installedCommit: () => newer,
      }, { railDir: join(dir, 'rail'), pin: older });
      expect(rc).toBe(0);
      expect(spawned).toBe(1);
      void repo;
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(stateRoot, { recursive: true, force: true }); }
  });
});

describe('RAIL-REGULAR-DOWNGRADE · the rail graph reads rc 3 as a retryable refusal', () => {
  test('install partial_rc [RAIL_OLD_TARGET_RC] → partial → left-hosts stops → unlock-fail', () => {
    const { parse } = require('yaml') as typeof import('yaml');
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    const g = parse(readFileSync(join(import.meta.dir, '..', '..', 'graphs', 'ops', 'rail.yaml'), 'utf8')) as {
      nodes: Array<{ node_id: string; input?: { partial_rc?: number[]; ok_rc?: number[] } }>; edges: Array<{ from: string; map: Record<string, string> }> };
    const install = g.nodes.find(n => n.node_id === 'install')!;
    expect(install.input?.partial_rc).toContain(RAIL_OLD_TARGET_RC);
    expect(install.input?.ok_rc ?? [0]).not.toContain(RAIL_OLD_TARGET_RC);
    expect(g.edges.find(e => e.from === 'install')!.map.partial).toBe('left-hosts');
    expect(g.edges.find(e => e.from === 'left-hosts')!.map.stop).toBe('unlock-fail');
  });
});
