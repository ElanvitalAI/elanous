import { expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { landReadDeps, registerLandCommands } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { governorHome, readLedgerWindow } from '../../../kit/gh-governor/index.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { createLandedReader, landedFactsPath, liveLandedReadPolicy } from '../../../land-graph/landed-local.js';
import type { LandDeps, PrInfo, TickResult } from '../../../land-graph/land-graph.js';
import { landingOwner } from '../../../org/land-authority.js';

const limit = liveLandedReadPolicy().readsPerRun;
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

async function world(check: (root: string, run: (count: number, repair?: boolean) => Promise<TickResult>) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'land-budget-'));
  const prev = getElanousConfigDirOverride(), exit = process.exitCode, log = console.log;
  const env = { ...process.env };
  try {
    setElanousConfigDir(root);
    process.env.ELANOUS_TRACK = landingOwner();
    delete process.env.ELANOUS_ACTOR;
    const git = (...args: string[]) => {
      const r = runGitCommand(root, args);
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    git('init', '-q');
    const createdAt = '2026-12-01T00:00:00Z', mergedAt = '2026-12-03T00:00:00Z';
    const merged: Record<number, PrInfo> = {};
    for (const i of range(19)) {
      const number = 100 + i;
      git('-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '--allow-empty', '-qm', `change (#${number})`);
      const sha = git('rev-parse', 'HEAD');
      const headRef = `feat/${number}`;
      if (i <= 19 - limit) merged[number] = { number, state: 'MERGED', base: 'main', headRef, head: sha,
        title: 'cached', draft: false, author: 'sim', files: ['src/a.ts'], mergeSha: sha, createdAt, mergedAt };
      else writeFileSync(join(root, String(number)), JSON.stringify({ number, state: 'MERGED', baseRefName: 'main',
        headRefName: headRef, headRefOid: sha, mergeCommit: { oid: sha }, createdAt, mergedAt }));
    }
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    mkdirSync(dirname(landedFactsPath(root)));
    writeFileSync(landedFactsPath(root), JSON.stringify({ v: 1, merged, notMerged: {} }));
    const file = snapshotPath(root, { cwd: root, slug: null });
    mkdirSync(dirname(file), { recursive: true });
    // The stale snapshot still lists the first merged parent.
    writeFileSync(file, JSON.stringify({ v: 1, fetchedAt: Date.now(), prs: range(101).map(number => ({ number })) }));
    process.env.LAND_GRAPH_GH = join(root, 'gh-sim');
    writeFileSync(process.env.LAND_GRAPH_GH, '#!/bin/sh\ncat "$3"\n', { mode: 0o755 });
    writeFileSync(join(root, '900'), '{"state":"CLOSED"}');
    const results: TickResult[] = [];
    console.log = line => results.push(JSON.parse(String(line)));
    await check(root, async (count, repair = false) => {
      process.exitCode = 0;
      const deps = (): LandDeps => {
        const { repairReconcile, ...reads } = landReadDeps({ root, slug: null }, root, root, {}, undefined, () => git('rev-parse', 'HEAD'));
        return { ...reads, stateRoot: root, mode: 'live', slots: 1, now: () => new Date(),
          listPrs: async () => range(count).map(n => ({ number: 1000 + n, base: `feat/${n}`, draft: false,
            title: `fleet proposal for #${n}`, state: 'OPEN', head: 'a'.repeat(40), author: 'sim', files: [],
            createdAt: '2026-12-02T00:00:00Z', headRef: `fleet/proposal-${n}-123456abcdef` })),
          prNow: async () => null, receipt: () => null, olderReceiptHead: () => null,
          focused: () => ({ pass: 0, fail: 0 }), security: () => [], post() {}, record() {},
          land: async () => { throw new Error('unexpected land'); }, closePr: () => ({ ok: true }),
          repairReconcile: { ...repairReconcile!, markDone() {}, board: () => ({ version: '0.4.23',
            items: (repair ? [101, 900] : []).map(n => ({ id: `LAND-REPAIR-${n}`, status: 'yellow', evidence: '' })) }) },
        };
      };
      const cli = new Command();
      registerLandCommands(cli, deps);
      await cli.parseAsync(['land-graph', '--once', '--json'], { from: 'user' });
      return results.shift()!;
    });
  } finally {
    console.log = log;
    process.exitCode = exit ?? 0;
    for (const key of ['LAND_GRAPH_GH', 'ELANOUS_TRACK', 'ELANOUS_ACTOR']) {
      if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
    }
    if (prev) setElanousConfigDir(prev); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}

const last = (root: string) => join(root, 'land-graph', 'last-tick.json');
test('LAND-GRAPH-GH-CALL-BUDGET · live --once, competing lock, restart and shared repair allowance', () =>
  world(async (root, run) => {
    const pair = await Promise.all([run(127, true), run(127, true)]);
    expect(pair.filter(r => r.locked)).toHaveLength(1);
    const first = pair.find(r => !r.locked)!;
    const verify = (r: TickResult, gh: number) => {
      expect(r.error ?? r.recordError).toBeUndefined();
      expect(r.landedReadActor).toStartWith('graph:land-graph/');
      expect(r.landedReads?.gh).toBe(gh);
      expect(JSON.parse(readFileSync(last(root), 'utf8'))).toMatchObject({
        landedReadActor: r.landedReadActor, landedReads: r.landedReads, decisions: r.decisions.length });
      const rows = readLedgerWindow(root, Date.now() - 86400000, Date.now());
      expect(rows.filter(x => x.a === r.landedReadActor && x.l === 'pr view')).toHaveLength(gh);
    };
    verify(first, limit);
    expect(first.decisions).toHaveLength(127);
    expect(first.decisions.filter(d => d.why.includes('landed at'))).toHaveLength(19);
    expect(first.landedReads).toMatchObject({ cache: 19 - limit, localOpen: 100, localNotOnMain: 8, budget: 1 });
    expect(first.repairReconcile?.closed.map(x => x.id)).toContain('LAND-REPAIR-101');
    const restart = await run(128, true);
    verify(restart, 1);
    expect(restart.landedReadActor).not.toBe(first.landedReadActor);
    expect(restart.landedReads?.cache).toBe(19);
    verify(await run(0), 0);
  }), 30000);

for (const fault of ['git', 'facts', 'snapshot', 'result', 'ledger', 'transport']) {
  test(`land-graph --once fails visibly on ${fault} failure`, () => world(async (root, run) => {
    if (fault === 'git') runGitCommand(root, ['update-ref', '-d', 'refs/remotes/origin/main']);
    if (fault === 'facts') writeFileSync(landedFactsPath(root), '{');
    if (fault === 'snapshot') writeFileSync(snapshotPath(root, { cwd: root, slug: null }), '{');
    if (fault === 'result') mkdirSync(last(root));
    if (fault === 'ledger') writeFileSync(join(governorHome(root), 'ledger'), 'blocked');
    if (fault === 'transport') writeFileSync(process.env.LAND_GRAPH_GH!, '#!/bin/sh\necho "connection reset by peer" >&2\nexit 1\n');
    const r = await run(127);
    expect(r.recordError ?? r.error).toContain(({ git: 'main index', facts: 'facts read', snapshot: 'snapshot unreadable', result: 'last-tick-write',
      ledger: 'ledger write', transport: 'gh pr view' } as Record<string, string>)[fault]!);
    expect(process.exitCode).toBe(1);
    expect(r.landedReads?.gh).toBeLessThanOrEqual(limit);
    if (fault === 'transport') expect(readLedgerWindow(root, Date.now() - 86400000, Date.now())).toHaveLength(limit);
  }), 30000);
}

test('one long tick never re-arms the train holder window', () => {
  const policy = liveLandedReadPolicy();
  let now = 0;
  const reader = createLandedReader({ stateRoot: '', policy, singleRun: true, now: () => now,
    mainIndex: () => null, openNumbers: () => null, ghRead: () => null });
  for (const _ of range(limit)) expect(reader.reserve()).toBe(true);
  now += policy.budgetWindowSec * 1000;
  expect(reader.reserve()).toBe(false);
});
