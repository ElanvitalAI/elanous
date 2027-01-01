import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { Command } from 'commander';
import { registerLandCommands } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { appendRepairRow } from '../../../kit/smart-merge/repair-lane.js';
import { landingOwner } from '../../../org/land-authority.js';
import type { LandDeps, PrInfo } from '../../../land-graph/land-graph.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queuePrRebuild } from '../../../autopilot/runner.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { listHarnessQueue } from '../../../harness/harness-queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-REBUILD-GOAL-CARRY-CORE-MUSTFIX',
  title: 'Repair run carries the full current review into the rebuild',
  async run(ctx) {
    const root = ctx.universeRoot;
    // Exercise the real CLI wiring in a separate local universe. Git's origin is a local bare repository;
    // PR metadata and the stored reviewer output are the external boundaries.
    const live = join(root, 'live');
    const repo = join(live, 'repo');
    const remote = join(live, 'origin.git');
    mkdirSync(repo, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git(live, 'init', '--bare', '-q', remote);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.ts'), 'fixture\n');
    git(repo, 'add', 'a.ts');
    git(repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', 'origin', 'main');
    const source = 'c'.repeat(40);
    const raw = 'Live review: ' + 'preserve all necessary detail; '.repeat(8) + '\nand its second line';
    mkdirSync(join(live, 'review-results'));
    writeFileSync(join(live, 'review-results', `pr-31-${source.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: source, model: resourceFacts().review.primary,
      securityFindings: [], mustFix: [raw],
    }));
    writeFileSync(join(live, 'config.json'), JSON.stringify({ land: { graph: { repo } }, release: { graph: { version: '0.1.0' } } }));
    appendRepairRow(live, { at: '2026-12-18T00:00:00Z', pr: 31, head: source, result: 'needs-rebuild', why: 'fixture exhausted' });
    const pr: PrInfo = { number: 31, head: source, base: 'main', draft: false, state: 'OPEN',
      title: 'fixture', author: 'sim', files: ['a.ts'], headRef: 'fixture' };
    await queuePrRebuild({ number: 31, head: 'd'.repeat(40), files: ['a.ts'] },
      { repo: 'fixture/rebuild', cwd: repo }, { base: 'main', seat: 'OP' }, live, { onBase: paths => paths });
    const old = listHarnessQueue({ root: live })[0]!;
    assert.ok(!old.input.includes(raw));
    // Also reconcile a goal prepared at the right head before its review arrived.
    const direct = { repo: 'fixture/rebuild', cwd: repo };
    const directOpts = { onBase: (paths: readonly string[]) => paths };
    const initial = await queuePrRebuild({ number: 32, head: source, files: ['a.ts'] }, direct, { base: 'main', seat: 'OP' }, live, directOpts);
    const current = await queuePrRebuild({ number: 32, head: source, files: ['a.ts'], mustFix: [raw] }, direct, { base: 'main', seat: 'OP' }, live, directOpts);
    assert.notEqual(current.id, initial.id);
    assert.ok(listHarnessQueue({ root: live }).find(row => row.id === current.id)!.input.includes(raw));
    const before = listHarnessQueue({ root: live });
    await assert.rejects(queuePrRebuild({ number: 33, head: source, files: [] }, direct, { base: 'main', seat: 'OP' }, live, directOpts), /target paths/);
    assert.deepEqual(listHarnessQueue({ root: live }), before);
    const previous = getElanousConfigDirOverride();
    const track = process.env.ELANOUS_TRACK;
    const ghRepo = process.env.GH_REPO;
    const exit = process.exitCode;
    try {
      setElanousConfigDir(live);
      process.env.ELANOUS_TRACK = landingOwner();
      process.env.GH_REPO = 'fixture/rebuild';
      const deps = (): LandDeps => ({ stateRoot: live, now: () => new Date('2026-12-18T01:00:00Z'),
        mode: 'live', slots: 1, listPrs: async () => [pr], prNow: async () => pr,
        receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {} });
      const cli = new Command();
      registerLandCommands(cli, deps);
      await cli.parseAsync(['land', 'repair', 'run', '--json'], { from: 'user' });
      const queued = listHarnessQueue({ root: live }).filter(row => row.idempotencyKey === 'pr-rebuild:fixture/rebuild#31');
      assert.equal(queued.length, 1, `expected one CLI rebuild row, observed ${JSON.stringify(queued)}`);
      assert.notEqual(queued[0]!.id, old.id);
      assert.ok(queued[0]!.input.includes(source));
      assert.ok(queued[0]!.input.includes(raw), `expected stored review ${JSON.stringify(raw)}, observed ${JSON.stringify(queued[0]!.input)}`);
    } finally {
      if (previous) setElanousConfigDir(previous); else resetElanousConfigDir();
      if (track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = track;
      if (ghRepo === undefined) delete process.env.GH_REPO; else process.env.GH_REPO = ghRepo;
      process.exitCode = exit;
    }
    return { ok: true };
  },
}];
