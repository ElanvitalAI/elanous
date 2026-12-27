import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56026-PROOF',
  title: 'A release bump conflict retains the newer manifests and draft, and landing requires a green same-head receipt',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: repo, encoding: 'utf8' });
    const mustGit = (...args: string[]) => {
      const result = git(...args);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const manifests = ['package.json', 'server.json', 'integrations/acp-registry/elanous/agent.json'];
    const draft = 'release/0.4.28-draft.md';
    const write = (path: string, data: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), data);
    };
    const writeManifests = (version: string) => {
      write(manifests[0]!, JSON.stringify({ name: 'elanous', version }, null, 2) + '\n');
      write(manifests[1]!, JSON.stringify({ version, packages: [{ version }] }, null, 2) + '\n');
      write(manifests[2]!, JSON.stringify({ version, distribution: { npx: { package: `elanous@${version}` } } }, null, 2) + '\n');
    };
    mustGit('init', '-q', '-b', 'main');
    writeManifests('0.4.27-dev.0');
    mustGit('add', '.');
    mustGit('commit', '-qm', 'base');
    mustGit('checkout', '-qb', 'repair');
    writeManifests('0.4.28-dev.0');
    write(draft, '# Elanous 0.4.28\n\n## Fix\n');
    mustGit('add', '.');
    mustGit('commit', '-qm', 'release bump');
    const oldHead = mustGit('rev-parse', 'HEAD');
    mustGit('checkout', '-q', 'main');
    writeManifests('0.4.29-dev.0');
    mustGit('commit', '-qam', 'newer version');
    const main = mustGit('rev-parse', 'HEAD');
    mustGit('checkout', '-q', 'repair');
    assert.notEqual(git('merge', '--no-edit', 'main').status, 0);
    assert.deepEqual(mustGit('diff', '--name-only', '--diff-filter=U').split('\n').sort(), [...manifests].sort());
    // Keep main's newer version in the conflicting files; Git retains the PR-only draft.
    mustGit('checkout', '--theirs', '--', ...manifests);
    mustGit('add', ...manifests);
    mustGit('commit', '-qm', 'resolve version conflict');
    const head = mustGit('rev-parse', 'HEAD');
    mustGit('merge-base', '--is-ancestor', main, head);
    const packageJson = JSON.parse(readFileSync(join(repo, manifests[0]!), 'utf8'));
    const server = JSON.parse(readFileSync(join(repo, manifests[1]!), 'utf8'));
    const agent = JSON.parse(readFileSync(join(repo, manifests[2]!), 'utf8'));
    assert.equal(packageJson.version, '0.4.29-dev.0');
    assert.equal(server.version, '0.4.29-dev.0');
    assert.equal(server.packages[0].version, '0.4.29-dev.0');
    assert.equal(agent.version, '0.4.29-dev.0');
    assert.equal(agent.distribution.npx.package, 'elanous@0.4.29-dev.0');
    assert.equal(readFileSync(join(repo, draft), 'utf8'), '# Elanous 0.4.28\n\n## Fix\n');

    const pr: PrInfo = { number: 56026, head, base: 'main', draft: false, state: 'OPEN', title: 'version bump', author: 'fixture', files: [draft] };
    const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['release-test.ts'], focusedExit: 0 };
    const cases = [
      { name: 'missing', receipt: null, older: null, action: 'wait', cls: 'no-receipt' },
      { name: 'stale', receipt: null, older: oldHead, action: 'refuse', cls: 'stale-head' },
      { name: 'conflict', receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } }, older: null, action: 'refuse', cls: 'merge-conflict' },
      { name: 'red', receipt: { ...receipt, red: { failed: [{ name: 'changed-tsc', exit: 1 }] } }, older: null, action: 'refuse', cls: 'pregate-red' },
      { name: 'green', receipt, older: null, action: 'land', cls: undefined },
    ];
    for (const row of cases) {
      const reads: Array<[number, string]> = [];
      const tick = await tickLand({
        stateRoot: join(ctx.universeRoot, row.name), now: () => new Date('2026-12-26T00:00:00Z'), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push([number, wanted]); return row.receipt?.head === wanted ? row.receipt : null; },
        olderReceiptHead: () => row.older, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        reviewHold: current => reviewAdmission({ pr: current.number, head: current.head, title: current.title, labels: [], files: [draft],
          landHold: null, pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, waivers: [],
          reviews: [{ head, verdict: 'pass', reviewer: 'terra', must: 0, security: 0, at: '2026-12-26T00:00:00Z' }],
          carries: () => ({ same: false, unmeasured: false, reason: 'new head' }),
        }, loadReviewHoldPolicy()),
        land: async () => { throw new Error('Dry simulation must not land'); }, post: () => {}, record: () => {},
      });
      assert.equal(tick.error, undefined);
      assert.ok(reads.some(([number, wanted]) => number === 56026 && wanted === head));
      const decision = tick.decisions.find(candidate => candidate.pr === 56026);
      assert.equal(decision?.action, row.action, row.name);
      assert.equal(decision?.cls, row.cls, row.name);
      ctx.recorder.event('land.repair.56026', { case: row.name, action: decision?.action, cls: decision?.cls ?? null });
    }
    return { ok: true };
  },
}];
