import { spawnSync } from 'node:child_process';
import { governorHome, liveGhGovernorPolicy, readLedgerWindow } from '../../../kit/gh-governor/index.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proposalHistoryReader, stackHistoryReader } from '../../../cli/land-graph-cli.js';
import { burst, expected } from './gh-graphql-quota-triage-burst.js';

test('supervisors/GOAL-GH-GRAPHQL-QUOTA-TRIAGE-BURST-PROOF', () => {
  const root = mkdtempSync(join(tmpdir(), 'quota-triage-'));
  try {
    expect(burst(join(root, 'live'))).toEqual(expected);
    const off = burst(join(root, 'mutation'), true);
    expect(off.attempts.map(a => a[0])).toEqual([1, 1, 1, 1, 1]);
    expect(off.refused).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('the open parent stays local and missing bases share a closed-history batch', () => {
  const prs = ['main', 'parent', 'old', 'other'].map((base, number) => ({
    base, number, headRef: number ? 'child-' + number : 'parent', head: 'a'.repeat(40),
    state: 'OPEN' as const, draft: false, title: '', author: '', files: [],
  }));
  const calls: string[] = [];
  const history = stackHistoryReader(prs, 3, fields => {
    calls.push(fields);
    return { b0: { nodes: [{ state: 'CLOSED', number: 8 }] }, b1: { nodes: [] } };
  });
  expect(history(prs[1]!)).toEqual({ state: 'UNKNOWN' });
  expect(calls).toHaveLength(0);
  expect(history(prs[2]!)).toEqual({ state: 'CLOSED', number: 8 });
  expect(history(prs[3]!)).toEqual({ state: 'UNKNOWN' });
  expect(calls).toHaveLength(1);
  expect(calls[0]).not.toMatch(/OPEN|parent/);

  const offers = prs.map(p => ({ ...p, base: 'main', title: 'fleet proposal for #7' }));
  const proposals = proposalHistoryReader(offers, offers.length, fields => {
    calls.push(fields);
    return { p1: { timelineItems: { nodes: [{ __typename: 'AutomaticBaseChangeSucceededEvent', newBase: 'main', oldBase: 'old' }] } },
      p2: { timelineItems: { nodes: [] } } };
  });
  expect(proposals(offers[1]!)).toBe('old');
  expect(proposals(offers[2]!)).toBeNull();
  expect(() => proposals(offers[3]!)).toThrow('unavailable');
  expect(calls).toHaveLength(2);
  expect(calls[1]).not.toMatch(/state|headRefOid|baseRefName/);
});

test('land inventory passes the explicit triage tag through the live gh CLI, independently of the graph actor', () => {
  const root = mkdtempSync(join(tmpdir(), 'quota-door-'));
  try {
    const bin = join(root, 'fake-gh');
    writeFileSync(bin, '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
    const target = { slug: 'sim/demo', root: null };
    const now = Date.now();
    const policy = liveGhGovernorPolicy()!;
    const cap = policy.budget.graphqlPerCallerPerHour!['pr-triage']!;
    expect(cap).toBeTruthy(); // Source: graphs/policies/gh-governor.yaml must allow a first triage refresh.
    const dir = governorHome(root);
    mkdirSync(join(dir, 'callers'), { recursive: true });
    writeFileSync(join(dir, 'callers', 'pr-triage.json'), JSON.stringify(Array(cap).fill(now)));
    writeFileSync(snapshotPath(root, target), JSON.stringify({ v: 1, fetchedAt: now - policy.snapshot.ttlSec * 1000,
      prs: [{ number: 7, files: [] }] }));
    const child = spawnSync(process.execPath, ['-e', `
      import { openPrsFromSnapshot } from ${JSON.stringify(join(import.meta.dir, '../../../cli/land-graph-cli.ts'))};
      const read = caller => openPrsFromSnapshot(${JSON.stringify(target)}, process.env.ELANOUS_STATE_DIR, caller);
      console.log(JSON.stringify([read('pr-triage'), read('land-graph')]));
    `], { encoding: 'utf8', env: { HOME: root, PATH: process.env.PATH, ELANOUS_STATE_DIR: root,
      ELANOUS_STATE_DIR_SOURCE: 'explicit', LAND_GRAPH_GH: bin, ELANOUS_ACTOR: 'graph:land-graph/sim' } });
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual([[{ number: 7, files: [] }], []]);
    expect(readLedgerWindow(root, now, Date.now()).map(r => [r.caller, r.o])).toEqual([
      ['pr-triage', 'budget'], ['land-graph', 'ok'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('stackHistoryReader skips newer fork PRs and paginates until the latest same-repo history is found', () => {
  const prs = [
    { base: 'feat-coexist', number: 10, headRef: 'child-10', head: 'a'.repeat(40), state: 'OPEN' as const, draft: false, title: '', author: '', files: [] },
    { base: 'feat-paged', number: 11, headRef: 'child-11', head: 'a'.repeat(40), state: 'OPEN' as const, draft: false, title: '', author: '', files: [] },
    { base: 'feat-fork-only', number: 12, headRef: 'child-12', head: 'a'.repeat(40), state: 'OPEN' as const, draft: false, title: '', author: '', files: [] },
  ];
  const calls: string[] = [];
  const head = 'c'.repeat(40);
  const history = stackHistoryReader(prs, 3, fields => {
    calls.push(fields);
    if (calls.length === 1) {
      return {
        b0: {
          nodes: [
            { number: 99, state: 'CLOSED', headRefOid: 'b'.repeat(40), isCrossRepository: true },
            { number: 42, state: 'MERGED', headRefOid: head, isCrossRepository: false },
            { number: 39, state: 'CLOSED', isCrossRepository: false },
          ],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
        b1: {
          nodes: [{ number: 101, state: 'MERGED', headRefOid: 'd'.repeat(40), isCrossRepository: true }],
          pageInfo: { hasNextPage: true, endCursor: 'cursor-1' },
        },
        b2: {
          nodes: [{ number: 102, state: 'MERGED', headRefOid: 'e'.repeat(40), isCrossRepository: true }],
          pageInfo: { hasNextPage: false, endCursor: null },
        },
      };
    }
    return {
      b0: {
        nodes: [
          { number: 41, state: 'CLOSED', headRefOid: 'f'.repeat(40), isCrossRepository: false },
          { number: 40, state: 'MERGED', headRefOid: head, isCrossRepository: false },
        ],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    };
  });
  expect(history(prs[0]!)).toEqual({ state: 'MERGED', number: 42, head });
  expect(history(prs[1]!)).toEqual({ state: 'CLOSED', number: 41 });
  expect(history(prs[2]!)).toEqual({ state: 'UNKNOWN' });
  expect(calls).toHaveLength(2);
  expect(calls[0]).toContain('orderBy:{field:CREATED_AT,direction:DESC}');
  expect(calls[0]).not.toContain('first:1,');
  expect(calls[1]).toContain('after:"cursor-1"');
  expect(calls[1]).toContain('"feat-paged"');
});

test('feature-overlap live and land share one origin-slug snapshot refresh on the same repository', () => {
  const root = mkdtempSync(join(tmpdir(), 'overlap-land-slug-'));
  try {
    const repo = join(root, 'repo');
    const binDir = join(root, 'bin');
    const log = join(root, 'gh-calls.log');
    mkdirSync(repo, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    const init = spawnSync('git', ['init'], { cwd: repo, encoding: 'utf8' });
    expect(init.status, init.stderr).toBe(0);
    const remote = spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/sim/demo.git'], { cwd: repo, encoding: 'utf8' });
    expect(remote.status, remote.stderr).toBe(0);
    const ghBin = join(binDir, 'gh');
    writeFileSync(ghBin, `#!/bin/sh
echo "$@" >> ${JSON.stringify(log)}
case "$1 $2" in
  "pr list") echo '[{"number":7,"headRefOid":"${'a'.repeat(40)}","files":[]}]' ;;
  *) echo '{}' ;;
esac
`, { mode: 0o755 });
    const child = spawnSync(process.execPath, ['-e', `
      import { existsSync, readFileSync } from 'node:fs';
      import { prepareOverlapWalk } from ${JSON.stringify(join(import.meta.dir, '../../../kit/feature-overlap/live.js'))};
      import { readLandTickSnapshot } from ${JSON.stringify(join(import.meta.dir, '../../../cli/land-graph-cli.js'))};
      import { snapshotPath } from ${JSON.stringify(join(import.meta.dir, '../../../kit/gh-governor/open-pr-snapshot.js'))};
      const stateRoot = process.env.ELANOUS_STATE_DIR;
      const repo = ${JSON.stringify(repo)};
      prepareOverlapWalk({ stateRoot, repo, gitFree: true });
      const tick = readLandTickSnapshot(stateRoot, {}, { slug: 'sim/demo', root: repo });
      const calls = readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').filter(Boolean);
      const prListCalls = calls.filter(c => c.startsWith('pr list'));
      console.log(JSON.stringify({
        prListCount: prListCalls.length,
        slugSnapExists: existsSync(snapshotPath(stateRoot, { slug: 'sim/demo' })),
        cwdSnapExists: existsSync(snapshotPath(stateRoot, { slug: null })),
        tickCount: tick.prs.length,
      }));
    `], {
      encoding: 'utf8',
      env: {
        HOME: root,
        PATH: `${binDir}:${process.env.PATH}`,
        ELANOUS_STATE_DIR: root,
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
        LAND_GRAPH_GH: ghBin,
      },
    });
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({
      prListCount: 1,
      slugSnapExists: true,
      cwdSnapExists: false,
      tickCount: 1,
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
