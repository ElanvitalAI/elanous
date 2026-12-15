import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convergeGitHost } from './host.js';
import { loadGitHygienePolicy } from './index.js';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';
import { getNodeKind } from '../../graph-kinds/registry.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
const refList = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname)').split('\n');

test('Guardian converges a wide fetch while protecting open PR heads and recent gate refs', () => {
  const home = mkdtempSync(join(tmpdir(), 'git-hygiene-scene-'));
  const originalPath = process.env.PATH;
  try {
    const policy = loadGitHygienePolicy();
    const spec = policy.repos.repo_root!;
    const managed = join(home, spec.paths[0]!);
    const base = policy.fetch.base_refs[0]!;
    const main = base.slice('refs/heads/'.length);
    const origin = join(home, 'origin.git');
    const seed = join(home, 'seed');
    const bin = join(home, 'bin');
    mkdirSync(bin);
    const slug = 'sample/project';
    const url = `https://${policy.fetch.forge_host}/${slug}.git`;
    const pulls = [[
      { number: 17, head: { ref: 'active', repo: { full_name: slug } } },
      { number: 19, head: { ref: 'from-fork', repo: { full_name: 'fork/project' } } },
    ]];
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(pulls)}'\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${originalPath}`;
    git(home, 'init', '--bare', '--initial-branch', main, origin);
    git(home, 'init', '--initial-branch', main, seed);
    git(seed, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'Base');
    const sha = git(seed, 'rev-parse', 'HEAD');
    const forkRef = policy.fetch.open_pr_heads.replace('{number}', '19');
    const forkTracking = `${policy.fetch.open_pr_prefix}origin/${policy.fetch.open_pr_destination.replace('{number}', '19')}`;
    git(seed, 'push', origin, `HEAD:${base}`, 'HEAD:refs/heads/active', 'HEAD:refs/heads/closed', `HEAD:${forkRef}`, 'HEAD:refs/tags/upstream-release');
    mkdirSync(join(managed, '..'), { recursive: true });
    git(home, 'clone', origin, managed);
    git(managed, 'remote', 'set-url', 'origin', url);
    git(managed, 'config', `url.${origin}.insteadOf`, url);

    const gateRecent = `${policy.gate_refs.prefix}recent`;
    const gateExpired = `${policy.gate_refs.prefix}expired`;
    git(managed, 'update-ref', gateRecent, sha);
    git(managed, 'update-ref', gateExpired, sha);
    const now = Date.now();
    const expired = new Date(now - (policy.gate_refs.ttl_days + 1) * 86_400_000);
    utimesSync(join(managed, '.git', gateExpired), expired, expired);

    const [first] = convergeGitHost(policy, now, home);
    expect(first).toMatchObject({ status: 'ok', git_refs_over_budget: 0 });
    expect(first!.fetch_ms).toBeGreaterThanOrEqual(0);
    expect(first!.refs_before!).toBeGreaterThan(first!.refs_after!);
    const kept = [base, `refs/remotes/origin/${main}`, 'refs/remotes/origin/active', forkTracking, gateRecent];
    expect(refList(managed)).toEqual(expect.arrayContaining(kept));
    expect(refList(managed)).not.toContain(gateExpired);
    expect(refList(managed)).not.toContain('refs/remotes/origin/closed');
    expect(refList(managed)).not.toContain('refs/tags/upstream-release');
    expect(git(managed, 'config', 'fetch.prune')).toBe('true');
    expect(git(managed, 'config', 'remote.origin.tagOpt')).toBe('--no-tags');
    expect(git(managed, 'config', '--get-all', 'remote.origin.fetch').split('\n')).toEqual([
      '+refs/heads/active:refs/remotes/origin/active', `+${base}:refs/remotes/origin/${main}`, `+${forkRef}:${forkTracking}`,
    ]);

    git(managed, 'fetch', '--tags', 'origin', '+refs/heads/*:refs/remotes/origin/*');
    expect(refList(managed)).toContain('refs/remotes/origin/closed');
    expect(refList(managed)).toContain('refs/tags/upstream-release');
    const [second] = convergeGitHost(policy, now + 1, home);
    expect(second).toMatchObject({ status: 'ok', refs_after: first!.refs_after });
    expect(refList(managed)).toEqual(expect.arrayContaining(kept));
    expect(refList(managed)).not.toContain('refs/remotes/origin/closed');
    expect(refList(managed)).not.toContain('refs/tags/upstream-release');
    expect(refList(origin)).toEqual(expect.arrayContaining(['refs/heads/closed', 'refs/tags/upstream-release', forkRef]));

    const linked = join(home, 'linked');
    git(managed, 'worktree', 'add', '-b', 'checked-out', linked);
    git(managed, 'branch', 'published', sha);
    git(linked, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com',
      'commit', '--allow-empty', '-m', 'Unpublished');
    const unpublished = git(linked, 'rev-parse', 'HEAD');
    git(managed, 'branch', 'local-only', unpublished);
    git(linked, 'reset', '--hard', sha);
    writeFileSync(join(linked, 'local'), 'local changes');
    git(managed, 'update-ref', 'refs/remotes/origin/closed', sha);
    git(managed, 'update-ref', gateExpired, sha);
    utimesSync(join(managed, '.git', gateExpired), expired, expired);

    expect(convergeGitHost(policy, now + 2, home)[0]).toMatchObject({ status: 'ok' });
    expect(git(managed, 'rev-parse', 'local-only')).toBe(unpublished);
    expect(git(linked, 'symbolic-ref', 'HEAD')).toBe('refs/heads/checked-out');
    expect(readFileSync(join(linked, 'local'), 'utf8')).toBe('local changes');
    const after = refList(managed);
    expect(after).not.toContain('refs/heads/published');
    expect(after).not.toContain('refs/remotes/origin/closed');
    expect(after).not.toContain(gateExpired);

    // WORKTREE-REF-DELETE-GUARD (12-15): a worktree on OP/topic ⊕ the folded packed copy refs/heads/op/topic that pack-refs leaves on
    // a case-insensitive filesystem (same merged tip · not upstream → a deletion candidate). The checkout match is case-folded: kept.
    const topic = join(home, 'topic');
    git(managed, 'worktree', 'add', '-b', 'OP/topic', topic, sha);
    git(managed, 'pack-refs', '--all');
    const packedPath = join(managed, '.git', 'packed-refs');
    const packedLines = readFileSync(packedPath, 'utf8').split('\n').filter(Boolean);
    const entries: string[][] = [];
    for (const line of packedLines.filter(l => !l.startsWith('#'))) {
      if (line.startsWith('^')) entries.at(-1)!.push(line); else entries.push([line]);
    }
    entries.push([`${sha} refs/heads/op/topic`]);
    entries.sort((a, b) => (a[0]!.split(' ')[1]! < b[0]!.split(' ')[1]! ? -1 : 1));
    writeFileSync(packedPath, `${[...packedLines.filter(l => l.startsWith('#')), ...entries.flat()].join('\n')}\n`);
    expect(refList(managed)).toContain('refs/heads/op/topic');
    expect(convergeGitHost(policy, now + 3, home)[0]).toMatchObject({ status: 'ok' });
    expect(refList(managed)).toEqual(expect.arrayContaining(['refs/heads/op/topic', 'refs/heads/OP/topic']));
    expect(git(topic, 'rev-parse', 'HEAD')).toBe(sha);
  } finally {
    process.env.PATH = originalPath;
    rmSync(home, { recursive: true, force: true });
  }
});

test('the Guardian heartbeat routes every hygiene outcome into its pulse', () => {
  const path = join(import.meta.dir, '../../../graphs/triggers/guardian.yaml');
  const graph = parseGraphTemplateYaml(readFileSync(path, 'utf8'), path);
  expect(graph.errors).toEqual([]);
  const yaml = graph.template!;
  const node = yaml.nodes.find(node => node.nodeId === 'git-ref-hygiene')!;
  expect(yaml.entryNode).toBe(node.nodeId);
  // GRAPH-ADOPTION-CHOKEPOINT: hygiene → the daily adoption measure → the pulse — every outcome of both still reaches the tick
  expect(yaml.edges.find(edge => edge.from === node.nodeId)).toMatchObject({ map: { ok: 'graph-adoption', fail: 'graph-adoption', error: 'graph-adoption' } });
  expect(yaml.edges.find(edge => edge.from === 'graph-adoption')).toMatchObject({ map: { ok: 'tick', fail: 'tick', error: 'tick' } });
  expect(node.kind).toBe('kit:git-ref-hygiene');
  expect(getNodeKind('harness', node.kind)?.run).toEqual({ kit: { name: 'git-ref-hygiene' } });
});

test('a bare pregate mirror expires packed refs after their recorded retention window', () => {
  const home = mkdtempSync(join(tmpdir(), 'git-hygiene-mirror-'));
  try {
    const policy = loadGitHygienePolicy();
    const mirror = join(home, policy.repos.pregate_mirror!.paths[0]!);
    const base = policy.fetch.base_refs[0]!;
    const seed = join(home, 'seed');
    mkdirSync(join(mirror, '..'), { recursive: true });
    git(home, 'init', '--bare', mirror);
    git(home, 'init', seed);
    git(seed, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'Base');
    const retained = `${policy.gate_refs.prefix}packed`;
    git(seed, 'push', mirror, `HEAD:${base}`, `HEAD:${retained}`);
    git(mirror, 'symbolic-ref', 'HEAD', base);
    git(mirror, 'pack-refs', '--all');
    const now = Date.now();
    const [measured] = convergeGitHost(policy, now, home);
    expect(measured).toMatchObject({ status: 'ok', refs_before: 2, refs_after: 2, fetch_ms: null });
    expect(refList(mirror)).toContain(retained);
    const pastRetention = now + (policy.gate_refs.ttl_days + 1) * 86_400_000;
    expect(convergeGitHost(policy, pastRetention, home)[0]).toMatchObject({ status: 'ok', refs_before: 2, refs_after: 1 });
    expect(refList(mirror)).toEqual([base]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('worktree protection uses one inventory and no per-worktree status commands', () => {
  const home = mkdtempSync(join(tmpdir(), 'git-hygiene-worktrees-'));
  const originalPath = process.env.PATH;
  try {
    const policy = loadGitHygienePolicy();
    const mirror = join(home, policy.repos.pregate_mirror!.paths[0]!);
    const main = policy.fetch.base_refs[0]!.slice('refs/heads/'.length);
    mkdirSync(join(mirror, '..'), { recursive: true });
    git(home, 'init', '--initial-branch', main, mirror);
    git(mirror, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com',
      'commit', '--allow-empty', '-m', 'Base');
    git(mirror, 'worktree', 'add', '-b', 'linked', join(home, 'linked'));
    const bin = join(home, 'bin');
    mkdirSync(bin);
    const trace = join(bin, 'git-trace');
    writeFileSync(trace, '');
    writeFileSync(join(bin, 'git'), [
      '#!/bin/sh',
      'printf "%s\n" "$*" >> "${0%/*}/git-trace"',
      'PATH="${PATH#*:}" exec git "$@"',
    ].join('\n') + '\n', { mode: 0o755 });
    process.env.PATH = `${bin}:${originalPath}`;

    expect(convergeGitHost(policy, Date.now(), home)[0]).toMatchObject({ status: 'ok' });
    const commands = readFileSync(trace, 'utf8').trim().split('\n');
    expect(commands.filter(command => command.startsWith('worktree list'))).toHaveLength(1);
    expect(commands.filter(command => command.includes('status --porcelain'))).toEqual([]);
  } finally {
    process.env.PATH = originalPath;
    rmSync(home, { recursive: true, force: true });
  }
});
