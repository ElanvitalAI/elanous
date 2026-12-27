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
import { queueReviewedPrRebuild } from '../../../cli/land-graph-cli.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { listHarnessQueue } from '../../../harness/harness-queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REBUILD-GOAL-CARRY-CORE-MUSTFIX-PROOF',
  title: 'Rebuild goal preserves original head open core findings',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = { base: 'main', seat: 'OP' };
    const target = { repo: 'fixture/rebuild', cwd: root };
    const opts = { onBase: (paths: readonly string[]) => paths };
    const findings = ['A regression needs a fix\nincluding its boundary', 'Second core finding'];
    const dir = join(root, 'review-results');
    mkdirSync(dir);
    const head = 'a'.repeat(40);
    writeFileSync(join(dir, `pr-1-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: head, model: resourceFacts().review.primary, securityFindings: [],
      findings: [{ text: findings[0], class: 'core' }, { text: findings[1], class: 'core' },
        { text: findings[0], class: 'core' }, { text: 'already fixed', class: 'core', fixed: true }, { text: 'edge only', class: 'edge' }],
    }));
    const queue = (number: number, sourceHead: string) =>
      queueReviewedPrRebuild(dir, { number, head: sourceHead, files: ['a.ts'] }, target, policy, root, opts);
    await queue(1, head);
    // Same filename prefix, different full head. A stale review must not leak into the goal.
    const stale = head.slice(0, 12) + 'b'.repeat(28);
    writeFileSync(join(dir, `pr-2-${head.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: head, model: resourceFacts().review.primary,
      securityFindings: [], findings: [{ text: 'stale defect', class: 'core' }],
    }));
    await queue(2, stale);
    const rows = listHarnessQueue({ root });
    assert.equal(rows.length, 2);
    for (const finding of findings) assert.equal(rows[0]!.input.split(finding).length - 1, 1, finding);
    assert.ok(rows[0]!.input.includes(head));
    assert.ok(!rows[1]!.input.includes('stale defect'));
    assert.ok(!rows[1]!.input.includes('open core must-fix'));
    assert.ok(!rows[0]!.input.includes('already fixed'));
    assert.ok(!rows[0]!.input.includes('edge only'));
    assert.ok(readFileSync(rows[0]!.launchArgs![2]!, 'utf8').includes(rows[0]!.input));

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
    const raw = 'Live review: preserve this original text\nand its second line';
    mkdirSync(join(live, 'review-results'));
    writeFileSync(join(live, 'review-results', `pr-31-${source.slice(0, 12)}.json`), JSON.stringify({
      reviewed: true, verdict: 'fail', headCommit: source, model: resourceFacts().review.primary,
      securityFindings: [], findings: [{ text: raw, class: 'core' }],
    }));
    writeFileSync(join(live, 'config.json'), JSON.stringify({ land: { graph: { repo } }, release: { graph: { version: '0.1.0' } } }));
    appendRepairRow(live, { at: '2026-12-18T00:00:00Z', pr: 31, head: source, result: 'needs-rebuild', why: 'fixture exhausted' });
    const pr: PrInfo = { number: 31, head: source, base: 'main', draft: false, state: 'OPEN',
      title: 'fixture', author: 'sim', files: ['a.ts'], headRef: 'fixture' };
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
      const queued = listHarnessQueue({ root: live });
      assert.equal(queued.length, 1, `expected one CLI rebuild row, observed ${JSON.stringify(queued)}`);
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
