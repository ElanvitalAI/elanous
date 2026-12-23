import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchBase } from './self-review-cli.js';

test('REVIEW-BASE-READ-TAKES-NO-REF-LOCK: two base reads interleaved in one real repo each return the commit they fetched', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-base-')), remote = join(root, 'remote'), clone = join(root, 'clone');
  const run = (cwd: string, args: string[]) => spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  const must = (cwd: string, ...args: string[]) => { const r = run(cwd, args); if (r.status !== 0) throw new Error(`${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
  const commit = (text: string) => { writeFileSync(join(remote, 'a.ts'), text); must(remote, 'add', '.'); must(remote, 'commit', '-qm', text); return must(remote, 'rev-parse', 'HEAD'); };
  try {
    must(root, 'init', '-q', '-b', 'main', remote); const first = commit('one');
    must(root, 'clone', '-q', remote, clone); const tracked = must(clone, 'rev-parse', 'refs/remotes/origin/main');
    const git = (args: string[]) => run(clone, args);
    let second = '', reads = 0;
    const other: { value: string | null } = { value: null };
    // The first review has fetched and has not read its commit yet; main moves and a whole second review goes through.
    const interrupted = (args: string[]) => {
      if (args[0] === 'rev-parse' && reads++ === 0) { second = commit('two'); other.value = fetchBase(git, 'main'); }
      return git(args);
    };
    expect(fetchBase(interrupted, 'main')).toBe(first);
    expect(second).not.toBe(first);
    expect(other.value).toBe(second);
    expect(must(clone, 'for-each-ref', 'refs/elanous')).toBe('');
    expect(must(clone, 'rev-parse', 'refs/remotes/origin/main')).toBe(tracked);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
