import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { repairFactsReader, liveRepairFacts } from '../../../kit/fleet-conductor/light-repair.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-CHECK-ASKED-ONCE', title: 'Waiting repair checks survive unchanged main and disjoint moves',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), cache = join(ctx.universeRoot, 'conductor');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main'); mkdirSync(join(repo, 'old'));
    for (let i = 0; i < 70; i++) writeFileSync(join(repo, `f${i}`), 'base\n');
    writeFileSync(join(repo, 'old', 'existing'), 'original\n'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD'), targets: { pr: number; branch: string; head: string }[] = [];
    for (let i = 0; i < 70; i++) {
      git('checkout', '-q', '-b', `p${i}`, base);
      writeFileSync(join(repo, `f${i}`), `branch ${i}\n`);
      if (i === 2) writeFileSync(join(repo, 'old', 'new'), 'new\n');
      git('add', '.'); git('commit', '-qm', 'branch'); targets.push({ pr: i + 1, branch: `p${i}`, head: git('rev-parse', 'HEAD') });
    }
    git('checkout', '-q', 'main'); git('remote', 'add', 'origin', repo);
    const policy = loadFleetConductorPolicy(), bin = join(ctx.universeRoot, 'bin'), log = join(ctx.universeRoot, 'git-log');
    mkdirSync(bin); const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$1" >> "${log}"\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const round = () => {
      writeFileSync(log, ''); const path = process.env.PATH;
      try {
        process.env.PATH = `${bin}:${path}`;
        const reader = repairFactsReader(policy, repo, cache), answers = targets.map(t => reader(t));
        const commands = readFileSync(log, 'utf8').split('\n');
        assert.equal(commands.filter(x => x === 'merge-tree').length, reader.stats().asked);
        const diffs = commands.filter(x => x === 'diff').length;
        assert.equal(diffs, reader.stats().asked + (reader.stats().carried > 0 ? 1 : 0));
        return { answers, counts: reader.stats() };
      } finally { process.env.PATH = path; }
    };
    const first = round(), second = round(), third = round();
    assert.deepEqual(first.counts, { asked: 70, kept: 0, carried: 0 });
    assert.deepEqual(second.counts, { asked: 0, kept: 70, carried: 0 });
    assert.deepEqual(third, second); assert.deepEqual(first.answers, second.answers);
    writeFileSync(join(repo, 'f0'), 'main conflict\n'); writeFileSync(join(repo, 'f1'), 'branch 1\n');
    git('add', '.'); git('commit', '-qm', 'overlap');
    const overlap = round(); assert.deepEqual(overlap.counts, { asked: 2, kept: 0, carried: 68 }); assert.equal(overlap.answers[0]?.conflict, true);
    writeFileSync(join(repo, 'unrelated'), 'x\n'); git('add', '.'); git('commit', '-qm', 'disjoint');
    const disjoint = round(); assert.deepEqual(disjoint.counts, { asked: 0, kept: 0, carried: 70 });
    const main = git('rev-parse', 'HEAD'); assert.ok(JSON.parse(readFileSync(join(cache, 'repair-facts.json'), 'utf8')).every((r: { main: string }) => r.main === main));
    writeFileSync(join(cache, 'repair-facts.json'), '[{"main":');
    const broken = round(); assert.deepEqual(broken.counts, { asked: 70, kept: 0, carried: 0 });
    assert.deepEqual(broken.answers, targets.map(t => liveRepairFacts(t, policy, repo)));
    git('reset', '-q', '--hard', base); writeFileSync(join(repo, 'rewritten'), 'x\n'); git('add', '.'); git('commit', '-qm', 'rewrite');
    assert.equal(round().counts.asked, 70);
    renameSync(join(repo, 'old'), join(repo, 'new')); git('add', '-A'); git('commit', '-qm', 'rename folder');
    const renamed = round(); assert.deepEqual(renamed.counts, { asked: 1, kept: 0, carried: 69 });
    assert.deepEqual(renamed.answers, targets.map(t => liveRepairFacts(t, policy, repo)));
    const stale = targets[0]!; git('checkout', '-q', stale.branch); writeFileSync(join(repo, 'f0'), 'new head\n'); git('add', '.'); git('commit', '-qm', 'move head');
    const moved = { ...stale, head: git('rev-parse', 'HEAD') }; git('checkout', '-q', 'main');
    const reader = repairFactsReader(policy, repo, cache);
    assert.equal(reader(stale), null); assert.deepEqual(reader(moved), liveRepairFacts(moved, policy, repo)); assert.equal(reader.stats().asked, 1);
    reader.prune(new Set([moved.head])); assert.equal(JSON.parse(readFileSync(join(cache, 'repair-facts.json'), 'utf8')).length, 1);
    return { ok: true };
  },
}];
