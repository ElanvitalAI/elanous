import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convergeGitHost } from './host.js';
import { loadGitHygienePolicy } from './index.js';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';
import { getNodeKind } from '../../graph-kinds/registry.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
/** the shipped rules without the seven days of waiting: what may go, not when */
// Source: #50714 — zero days lets this fixture test eligibility without waiting.
const withoutWait = () => { const p = loadGitHygienePolicy(); return { ...p, deletion: { ...p.deletion, min_age_days: 0 } }; };
const refList = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname)').split('\n');

test('Guardian converges a wide fetch while protecting open PR heads and recent gate refs', () => {
  const home = mkdtempSync(join(tmpdir(), 'git-hygiene-scene-'));
  const originalPath = process.env.PATH;
  try {
    const policy = withoutWait();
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

    convergeGitHost(policy, now - 1000, home); // the first pass only starts the clock of names git keeps packed
    const [first] = convergeGitHost(policy, now, home);
    expect(first).toMatchObject({ status: 'ok', git_refs_over_budget: 0 });
    expect(first!.fetch_ms).toBeGreaterThanOrEqual(0);
    expect(first!.refs_before!).toBeGreaterThan(first!.refs_after!);
    const kept = [base, `refs/remotes/origin/${main}`, 'refs/remotes/origin/active', forkTracking, gateRecent];
    expect(refList(managed)).toEqual(expect.arrayContaining(kept));
    expect(refList(managed)).not.toContain(gateExpired);
    expect(refList(managed)).not.toContain('refs/remotes/origin/closed');
    expect(refList(managed)).toContain('refs/tags/upstream-release'); // a tag is a name somebody gave
    expect(git(managed, 'config', 'fetch.prune')).toBe('true');
    expect(git(managed, 'config', 'remote.origin.tagOpt')).toBe('--no-tags');
    expect(git(managed, 'config', '--get-all', 'remote.origin.fetch').split('\n')).toEqual([`+${base}:refs/remotes/origin/${main}`]);

    git(managed, 'fetch', '--tags', 'origin', '+refs/heads/*:refs/remotes/origin/*');
    expect(refList(managed)).toContain('refs/remotes/origin/closed');
    expect(refList(managed)).toContain('refs/tags/upstream-release');
    const [second] = convergeGitHost(policy, now + 60_000, home);
    expect(second).toMatchObject({ status: 'ok', refs_after: first!.refs_after });
    expect(refList(managed)).toEqual(expect.arrayContaining(kept));
    expect(refList(managed)).not.toContain('refs/remotes/origin/closed');
    expect(refList(managed)).toContain('refs/tags/upstream-release'); // a tag is a name somebody gave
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

    expect(convergeGitHost(policy, now + 120_000, home)[0]).toMatchObject({ status: 'ok' });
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
    expect(convergeGitHost(policy, now + 180_000, home)[0]).toMatchObject({ status: 'ok' });
    expect(refList(managed)).toEqual(expect.arrayContaining(['refs/heads/op/topic', 'refs/heads/OP/topic']));
    expect(git(topic, 'rev-parse', 'HEAD')).toBe(sha);
  } finally {
    process.env.PATH = originalPath;
    rmSync(home, { recursive: true, force: true });
  }
});

test('a fetch that is cut off leaves no program of its own behind, and one that ends in time says what it said before', () => {
  const home = mkdtempSync(join(tmpdir(), 'git-hygiene-cut-')), { PATH } = process.env, child = join(home, 'child');
  const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
  let left = 0;
  try {
    const shipped = withoutWait(), spec = { paths: ['repo'], open_prs: false, ref_budget: 300 };
    const policy = { ...shipped, repos: { repo_root: spec }, transport: { ...shipped.transport, command_timeout_ms: 3000 } };   // not-policy: a short limit for this scene
    const origin = join(home, 'origin.git'), repo = join(home, 'repo'), bin = join(home, 'bin'), real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    mkdirSync(bin); git(home, 'init', '-q', '--bare', '--initial-branch', 'main', origin); git(home, 'init', '-q', '--initial-branch', 'main', repo);
    git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-q', '--allow-empty', '-m', 'Base');
    git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', 'origin', 'main');
    // The program below the fetch goes on without its parent, as index-pack does once it has everything.
    const fetchWaits = 'for a; do [ "$a" = fetch ] && { sleep 300 & echo $! > "' + child + '"; wait; }; done';
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n${fetchWaits}\nexec "${real}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = `${bin}:${PATH}`;
    const [cut] = convergeGitHost(policy, Date.now(), home);
    expect(cut).toMatchObject({ status: 'error', incident: expect.stringContaining('ETIMEDOUT') });
    left = Number(readFileSync(child, 'utf8'));
    expect(left).toBeGreaterThan(1);
    for (let i = 0; i < 40 && alive(left); i++) Bun.sleepSync(50);
    expect(alive(left)).toBe(false);
    process.env.PATH = PATH; rmSync(child);
    const [whole] = convergeGitHost(policy, Date.now(), home);
    expect(whole).toMatchObject({ status: 'ok' });
    git(repo, 'remote', 'set-url', 'origin', join(home, 'gone.git'));
    expect(convergeGitHost(policy, Date.now(), home)[0]).toMatchObject({ status: 'error', incident: expect.stringContaining('failed (128)') });
    expect(existsSync(child)).toBe(false);
  } finally {
    process.env.PATH = PATH;
    if (left > 1 && alive(left)) process.kill(left);
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);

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
    git(mirror, 'config', 'core.bare', 'false'); // the HQ's repo.git: not bare by its word, no checkout in fact
    expect(refList(mirror)).toContain(retained);
    const pastRetention = now + (policy.gate_refs.ttl_days + 1) * 86_400_000;
    expect(convergeGitHost(policy, pastRetention, home)[0]).toMatchObject({ status: 'ok', refs_before: 2, refs_after: 1 });
    expect(refList(mirror)).toEqual([base]);

    // Three commits no lasting name here holds: one the forge has as a pull request, its parent, and one that is nowhere else. Only the last one stays.
    const make = (message: string, parent: string) => git(mirror, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit-tree', '-m', message, '-p', parent, `${base}^{tree}`);
    const parent = make('first head', base), pushed = make('second head', parent), alone = make('only here', base);
    const gate = (name: string) => `${policy.gate_refs.prefix}${name}`;
    for (const [name, oid] of [['parent', parent], ['pushed', pushed], ['alone', alone], ['alone-again', alone]] as const) git(mirror, 'update-ref', gate(name), oid);
    git(mirror, 'pack-refs', '--all');
    const later = pastRetention + 86_400_000, end = later + (policy.gate_refs.ttl_days + 1) * 86_400_000;
    convergeGitHost(policy, later, home);
    expect(convergeGitHost(policy, end, home)[0]).toMatchObject({ status: 'ok', deleted: [], unconfirmed: 4 }); // the forge did not answer
    expect(convergeGitHost(policy, end + 86_400_000, home, {}, false, [pushed])[0]).toMatchObject({ status: 'ok', deleted: [gate('parent'), gate('pushed')], unconfirmed: 2 });
    expect(refList(mirror)).toEqual([gate('alone'), gate('alone-again'), base]);
    expect(JSON.parse(readFileSync(join(mirror, 'elanous-git-hygiene-only-here.json'), 'utf8'))).toEqual([{ name: gate('alone'), oid: alone }, { name: gate('alone-again'), oid: alone }]);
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

    expect(convergeGitHost(policy, Date.now() + 8 * 86_400_000, home)[0]).toMatchObject({ status: 'ok' });
    const commands = readFileSync(trace, 'utf8').trim().split('\n');
    expect(commands.filter(command => command.startsWith('worktree list'))).toHaveLength(1);
    expect(commands.filter(command => command.includes('status --porcelain'))).toEqual([]);
  } finally {
    process.env.PATH = originalPath;
    rmSync(home, { recursive: true, force: true });
  }
});

test('GIT-REF-HYGIENE-NARROW: a name goes only after five days, only when GitHub keeps its commit for good, a few at a time, and it can be put back', () => {
  const home = mkdtempSync(join(tmpdir(), 'git-hygiene-narrow-'));
  const originalPath = process.env.PATH;
  try {
    const shipped = loadGitHygienePolicy();
    expect(shipped.deletion).toMatchObject({ min_age_days: 5, max_per_run: 5000 });
    const policy = { ...shipped, deletion: { ...shipped.deletion, max_per_run: 2 }, repos: { repo_root: shipped.repos.repo_root! } };
    const origin = join(home, 'origin.git'); const managed = join(home, policy.repos.repo_root.paths[0]!); const bin = join(home, 'bin');
    mkdirSync(bin); writeFileSync(join(bin, 'gh'), "#!/bin/sh\necho '[[]]'\n", { mode: 0o755 }); process.env.PATH = `${bin}:${originalPath}`;
    git(home, 'init', '--bare', '--initial-branch', 'main', origin);
    mkdirSync(join(managed, '..'), { recursive: true }); git(home, 'clone', '-q', origin, managed);
    git(managed, 'config', 'user.name', 'Fixture'); git(managed, 'config', 'user.email', 'fixture@example.com');
    const commit = (m: string) => { git(managed, 'commit', '--allow-empty', '-m', m); return git(managed, 'rev-parse', 'HEAD'); };
    git(managed, 'checkout', '-q', '-B', 'main'); const base = commit('Base');
    git(managed, 'push', '-q', 'origin', 'main');
    git(managed, 'checkout', '-q', '--detach'); const pulled = commit('In a closed pull request'); git(managed, 'push', '-q', 'origin', 'HEAD:refs/pull/5/head');
    git(managed, 'checkout', '-q', '--detach', base); const onlyHere = commit('Nowhere else');
    git(managed, 'checkout', '-q', 'main');
    const url = `https://${policy.fetch.forge_host}/sample/project.git`;
    git(managed, 'remote', 'set-url', 'origin', url); git(managed, 'config', `url.${origin}.insteadOf`, url);
    const old = ['refs/remotes/origin/a', 'refs/remotes/origin/b', 'refs/remotes/origin/pr/5'];
    git(managed, 'update-ref', old[0]!, base); git(managed, 'update-ref', old[1]!, base); git(managed, 'update-ref', old[2]!, pulled);
    git(managed, 'update-ref', 'refs/remotes/origin/lost', onlyHere); git(managed, 'update-ref', 'refs/salvage/x', onlyHere); git(managed, 'tag', 'proof', base);
    for (const name of ['refs/op-keep/x', 'refs/op-audit/x', 'refs/remotes/origin/salvage/x', 'refs/heads/OP/salvage-x']) git(managed, 'update-ref', name, base); // the forge has this commit, and they stay all the same
    git(managed, 'pack-refs', '--all');
    const stay = ['refs/op-keep/x', 'refs/op-audit/x', 'refs/remotes/origin/salvage/x', 'refs/heads/OP/salvage-x', 'refs/remotes/origin/lost', 'refs/salvage/x', 'refs/tags/proof', 'refs/heads/main'];
    const day = 86_400_000; const now = Date.now();

    expect(convergeGitHost(policy, now, home)[0]).toMatchObject({ status: 'ok', deleted: [] });
    expect(convergeGitHost(policy, now + 4 * day, home)[0]).toMatchObject({ status: 'ok', deleted: [] });
    expect(convergeGitHost(policy, now + 5 * day, home)[0]).toMatchObject({ status: 'ok', deleted: [] });
    expect(refList(managed)).toEqual(expect.arrayContaining([...old, ...stay]));
    // looking says what would go and changes nothing
    expect(convergeGitHost(policy, now + 8 * day, home, {}, true)[0]).toMatchObject({ deleted: old.slice(0, 2), unconfirmed: 1 });
    expect(JSON.parse(readFileSync(join(managed, '.git', 'elanous-git-hygiene-preview.json'), 'utf8'))).toEqual([
      { name: 'refs/remotes/origin/a', oid: base }, { name: 'refs/remotes/origin/b', oid: base },
    ]);
    expect(refList(managed)).toEqual(expect.arrayContaining([...old, ...stay]));
    expect(convergeGitHost(policy, now + 8 * day, home)[0]).toMatchObject({ status: 'ok', deleted: old.slice(0, 2), unconfirmed: 1 });
    expect(convergeGitHost(policy, now + 9 * day, home)[0]).toMatchObject({ status: 'ok', deleted: old.slice(2) }); // the limit left it for the next day
    expect(refList(managed)).toEqual(expect.arrayContaining(stay));
    for (const ref of old) expect(refList(managed)).not.toContain(ref);

    const list = readFileSync(join(managed, '.git', 'elanous-git-hygiene-deleted.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { name: string; oid: string });
    expect(list.map(r => r.name)).toEqual(old);
    git(managed, 'update-ref', list[2]!.name, list[2]!.oid);
    expect(git(managed, 'rev-parse', old[2]!)).toBe(pulled);
  } finally {
    process.env.PATH = originalPath;
    rmSync(home, { recursive: true, force: true });
  }
});

test('GIT-REF-HYGIENE-NARROW: without GitHub nothing is confirmed, a remote salvage name stays, and a rewritten branch never drops a commit only this house has', () => {
  const home = mkdtempSync(join(tmpdir(), 'git-hygiene-forge-'));
  const originalPath = process.env.PATH;
  try {
    const shipped = loadGitHygienePolicy();
    const day = 86_400_000; const now = Date.now(); const names = ['refs/remotes/origin/old', 'refs/remotes/origin/salvage/topic'];
    const bin = join(home, 'bin'); mkdirSync(bin); process.env.PATH = `${bin}:${originalPath}`;
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '${JSON.stringify([[{ number: 9, head: { ref: 'live', repo: { full_name: 'sample/project' } } }]])}'\n`, { mode: 0o755 });
    const build = (dir: string) => {
      const origin = join(home, `${dir}-origin.git`); const repo = join(home, dir);
      git(home, 'init', '--bare', '--initial-branch', 'main', origin); git(home, 'clone', '-q', origin, repo);
      git(repo, 'config', 'user.name', 'Fixture'); git(repo, 'config', 'user.email', 'fixture@example.com');
      git(repo, 'checkout', '-q', '-B', 'main'); git(repo, 'commit', '--allow-empty', '-m', 'Base'); git(repo, 'push', '-q', 'origin', 'main');
      for (const name of names) git(repo, 'update-ref', name, 'HEAD');
      return { origin, repo };
    };
    const only = (path: string, extra: object = {}) => ({ ...shipped, repos: { it: { paths: [path], open_prs: false, ref_budget: 9, ...extra } } });

    // a repository with no remote at all, and one whose remote is another folder: its own main proves nothing
    const alone = build('alone'); git(alone.repo, 'config', '--remove-section', 'remote.origin');
    const mirror = build('mirror');
    for (const policy of [only('alone', { allow_no_remote: true }), only('mirror')]) {
      convergeGitHost(policy, now, home);
      expect(convergeGitHost(policy, now + 8 * day, home)[0]).toMatchObject({ status: 'ok', deleted: [] });
    }
    for (const { repo } of [alone, mirror]) expect(refList(repo)).toEqual(expect.arrayContaining(names));

    const hub = build('hub'); const url = `https://${shipped.fetch.forge_host}/sample/project.git`;
    git(hub.repo, 'checkout', '-q', '--detach'); git(hub.repo, 'commit', '--allow-empty', '-m', 'First try'); const first = git(hub.repo, 'rev-parse', 'HEAD');
    git(hub.repo, 'push', '-q', 'origin', 'HEAD:refs/heads/live');
    git(hub.repo, 'checkout', '-q', '--detach', 'main'); git(hub.repo, 'commit', '--allow-empty', '-m', 'Rewritten'); const second = git(hub.repo, 'rev-parse', 'HEAD');
    git(hub.repo, 'push', '-q', '--force', hub.origin, 'HEAD:refs/heads/live'); git(hub.repo, 'checkout', '-q', 'main');
    git(hub.repo, 'remote', 'set-url', 'origin', url); git(hub.repo, 'config', `url.${hub.origin}.insteadOf`, url);
    const policy = only('hub', { open_prs: true }); const live = () => git(hub.repo, 'rev-parse', 'refs/remotes/origin/live');
    expect(live()).toBe(first);
    expect(convergeGitHost(policy, now, home)[0]).toMatchObject({ status: 'ok', unconfirmed: 1 });
    expect(live()).toBe(first); // only this house has it
    git(hub.repo, 'push', '-q', hub.origin, `${first}:refs/pull/9/head`);
    // tracking-ref-rewrite-before-its-days: GitHub holds the old commit now, and the name still waits
    git(hub.repo, 'pack-refs', '--all');
    expect(convergeGitHost(policy, now + 4 * day, home)[0]).toMatchObject({ status: 'ok', deleted: [] });
    expect(live()).toBe(first);
    expect(convergeGitHost(policy, now + 8 * day, home)[0]).toMatchObject({ status: 'ok', deleted: ['refs/remotes/origin/old'] });
    expect(live()).toBe(second);
    expect(refList(hub.repo)).toContain('refs/remotes/origin/salvage/topic');
    const back = readFileSync(join(hub.repo, '.git', 'elanous-git-hygiene-deleted.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { name: string; oid: string });
    expect(back.map(({ name, oid }) => ({ name, oid }))).toContainEqual({ name: 'refs/remotes/origin/live', oid: first });
  } finally {
    process.env.PATH = originalPath;
    rmSync(home, { recursive: true, force: true });
  }
});

test('CUT-TURN-REFS-EXPIRE: lists only expired cut-turn refs, marks unmerged and unreadable ones, and deletes nothing no forge keeps', () => {
  const home = mkdtempSync(join(tmpdir(), 'git-hygiene-cut-turn-'));
  try {
    const shipped = loadGitHygienePolicy();
    expect(shipped.cut_turn_refs).toEqual({ prefix: 'refs/elanous/cut-turn/', ttl_days: 5, delete: true });
    const repo = join(home, shipped.repos.pregate_mirror!.paths[0]!);
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '--object-format=sha1', '--initial-branch=main');
    git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'Base');
    const baseSha = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', '--detach', baseSha);
    git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '--allow-empty', '-m', 'Unmerged');
    const unmergedSha = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'checkout', '-q', 'main');

    const now = Date.now();
    const expired = new Date(now - (shipped.cut_turn_refs.ttl_days + 1) * 86_400_000);
    const fresh = new Date(now - 86_400_000);
    const refBroken = `${shipped.cut_turn_refs.prefix}aaa-broken`;
    const refMerged = `${shipped.cut_turn_refs.prefix}expired-merged`;
    const refUnmerged = `${shipped.cut_turn_refs.prefix}expired-unmerged`;
    const refFresh = `${shipped.cut_turn_refs.prefix}fresh-unmerged`;

    mkdirSync(join(repo, '.git', 'refs', 'elanous', 'cut-turn'), { recursive: true });
    writeFileSync(join(repo, '.git', refBroken), '000000000000000000000000000000000000dead\n');
    git(repo, 'update-ref', refMerged, baseSha);
    git(repo, 'update-ref', refUnmerged, unmergedSha);
    git(repo, 'update-ref', refFresh, unmergedSha);
    utimesSync(join(repo, '.git', refBroken), expired, expired);
    utimesSync(join(repo, '.git', refMerged), expired, expired);
    utimesSync(join(repo, '.git', refUnmerged), expired, expired);
    utimesSync(join(repo, '.git', refFresh), fresh, fresh);

    const [row1] = convergeGitHost(shipped, now, home);
    expect(row1).toMatchObject({ status: 'ok', deleted: [] });
    expect(row1!.expired_cut_turn).toEqual([
      expect.objectContaining({ name: refBroken, unmerged: 'unknown', error: expect.stringMatching(/^could not read:/u) }),
      { name: refMerged, oid: baseSha, unmerged: false },
      { name: refUnmerged, oid: unmergedSha, unmerged: true },
    ]);
    expect(refList(repo)).toEqual(expect.arrayContaining([refBroken, refMerged, refUnmerged, refFresh]));

    // A pass that only lists says nothing about the forge.
    const listing = { ...shipped, cut_turn_refs: { ...shipped.cut_turn_refs, delete: false } };
    const [row2] = convergeGitHost(listing, now + 1000, home);
    expect(row2).toMatchObject({ status: 'ok', deleted: [] });
    expect(row2!.unconfirmed).toBeUndefined();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
