// Contract tests for the batched PR commit-time reader (`commitTimesBatch`) — the shared
// two-subprocess shape (one `cat-file --batch-check` presence pass ⊕ one `git log --no-walk` time pass)
// that FED-SNAPSHOT-SINGLE-FLIGHT ④ made the PR loop's only commit-time path.
// Expected values are literals; the fake GitRunner counts subprocess calls.
import { describe, expect, test } from 'bun:test';
import { commitTimesBatch, type GitRunner } from './git.js';

const SHA = (c: string) => c.repeat(40);
const GIT_OPTS = { input: `${SHA('a')}\n${SHA('b')}\n${SHA('c')}\n`, noLazyFetch: true };

describe('feature-overlap commit-times batch (main contract)', () => {
  test('many PR heads → one cat-file presence pass ⊕ one log time pass; absent SHA stays out of the map', () => {
    const shas = [SHA('a'), SHA('b'), SHA('c')]; // c: not a commit here
    let calls = 0;
    const git: GitRunner = (cwd, args, timeoutMs, opts) => {
      calls++;
      expect(cwd).toBe('/tmp/any-repo');
      expect(timeoutMs).toBeGreaterThan(0);
      expect(opts?.noLazyFetch).toBe(true);
      if (args[0] === 'cat-file') {
        expect(args[1]).toBe('--batch-check=%(objectname) %(objecttype)');
        expect(opts?.input).toBe(GIT_OPTS.input);
        return { status: 0, out: `${SHA('a')} commit\n${SHA('b')} commit\n${SHA('c')} missing\n` };
      }
      expect(args[0]).toBe('log');
      expect(args[1]).toBe('--no-walk=unsorted');
      expect(args.slice(2)).toEqual(['--format=%H %ct', SHA('a'), SHA('b')]); // only present commits
      return { status: 0, out: `${SHA('a')} 1764600000\n${SHA('b')} 1764600061\n` };
    };
    const ms = commitTimesBatch(git, '/tmp/any-repo', shas, 30_000);
    expect(calls).toBe(2); // one presence ⊕ one time pass per chunk — never one git per PR
    expect([...ms.entries()]).toEqual([[SHA('a'), 1764600000000], [SHA('b'), 1764600061000]]);
  });
  test('unreadable git (status ≠ 0) → empty map (evidence unmeasured), one call; junk SHAs dropped before the call', () => {
    let calls = 0;
    const git: GitRunner = (_cwd, args) => { calls++; expect(args[0]).toBe('cat-file'); return { status: 128, out: '' }; };
    const ms = commitTimesBatch(git, '/tmp/any-repo', [SHA('d'), 'nothex', SHA('d')], 30_000);
    expect(calls).toBe(1); // presence pass failed → no time pass
    expect([...ms.entries()]).toEqual([]); // absent ≠ null-entry: the map omits it
  });
  test('a present non-commit object (e.g. blob) is not a commit time — no log pass', () => {
    let calls = 0;
    const git: GitRunner = (_cwd, args) => {
      calls++;
      if (args[0] === 'cat-file') return { status: 0, out: `${SHA('e')} blob\n` };
      return { status: 0, out: '' };
    };
    const ms = commitTimesBatch(git, '/tmp/any-repo', [SHA('e')], 30_000);
    expect(calls).toBe(1);
    expect([...ms.entries()]).toEqual([]);
  });
});
