// GH-PRVIEW-LOCAL-1206: `gh pr view <N> --json …` answered from the shared open-PR snapshot ⊕ git ls-remote (API 0).
import { describe, expect, test } from 'bun:test';
import { localGhAnswer, type LocalGit, type LocalViewPrs } from './local-answer.js';

const HEAD = 'a'.repeat(40); const OLD = 'b'.repeat(40); const TIP = 'c'.repeat(40);
const git = (lsOk = true): { run: LocalGit; calls: string[][] } => {
  const calls: string[][] = [];
  const run: LocalGit = (_cwd, args) => {
    calls.push([...args]);
    if (args[0] === 'config') return { status: 0, stdout: 'https://github.com/acme/widget.git\n' };
    if (args[0] === 'ls-remote') return lsOk ? { status: 0, stdout: `${HEAD}\trefs/pull/7/head\n${TIP}\trefs/heads/main\n` } : { status: 128, stdout: '' };
    return { status: 1, stdout: '' };
  };
  return { run, calls };
};
const row = { number: 7, headRefOid: OLD, headRefName: 'feature', baseRefName: 'main', state: 'OPEN', isDraft: false, title: 't', body: 'b', labels: [], author: { login: 'x' }, createdAt: '2026-12-06T00:00:00Z' };
const prs = (fresh: boolean): LocalViewPrs => () => ({ rows: [row], fresh });
const ask = (args: string[], fresh = true, lsOk = true) => {
  const g = git(lsOk);
  const a = localGhAnswer(['pr', 'view', ...args], '/w', { git: g.run, viewPrs: prs(fresh) });
  return { a, out: a?.stdout.toString() ?? null, calls: g.calls };
};

describe('gh pr view from the snapshot', () => {
  test('fresh: sorted compact JSON of the asked fields · head from ls-remote, not the row', () => {
    const r = ask(['7', '--json', 'state,headRefOid,title', '-R', 'acme/widget']);
    expect(r.out).toBe(`{"headRefOid":"${HEAD}","state":"OPEN","title":"t"}\n`);
    expect(r.a?.label).toBe('local pr view');
  });
  test('baseRefOid = the base tip from ls-remote · --jq .field prints a raw string', () => {
    expect(JSON.parse(ask(['7', '--json', 'baseRefOid']).out!)).toEqual({ baseRefOid: TIP });
    expect(ask(['7', '--json', 'headRefName', '--jq', '.headRefName']).out).toBe('feature\n');
    expect(ask(['7', '--json=isDraft', '-q', '.isDraft']).out).toBe('false\n');
  });
  test('no git needed when no oid is asked', () => {
    expect(ask(['7', '--json', 'title']).calls.filter(c => c[0] === 'ls-remote')).toEqual([]);
  });
  test('ls-remote failed → GitHub, fresh or stale (a snapshot head is never reported: a force-push must not reach a land)', () => {
    expect(ask(['7', '--json', 'headRefOid'], true, false).a).toBeNull();
    expect(ask(['7', '--json', 'baseRefOid'], true, false).a).toBeNull();
    expect(ask(['7', '--json', 'headRefOid'], false, false).a).toBeNull();
  });
  test('a row without baseRefName never reports main as its base oid', () => {
    const g = git();
    const { baseRefName: _b, ...noBase } = row;
    const a = localGhAnswer(['pr', 'view', '7', '--json', 'baseRefOid'], '/w', { git: g.run, viewPrs: () => ({ rows: [noBase], fresh: true }) });
    expect(a).toBeNull();
    expect(JSON.parse(localGhAnswer(['pr', 'view', '7', '--json', 'headRefOid'], '/w', { git: g.run, viewPrs: () => ({ rows: [noBase], fresh: true }) })!.stdout.toString()).headRefOid).toBe(HEAD);
  });
  test('stale snapshot: only creation-fixed fields (⊕ the git head) · volatile ones go to GitHub', () => {
    expect(ask(['7', '--json', 'headRefName,headRefOid'], false).a?.label).toBe('local pr view stale');
    for (const f of ['state', 'isDraft', 'title', 'body', 'baseRefName', 'baseRefOid', 'labels']) expect(ask(['7', '--json', f], false).a).toBeNull();
  });
  test('GitHub answers what the snapshot cannot: files · unknown field · not open · other flags · complex jq · object jq · no --json', () => {
    expect(ask(['7', '--json', 'files']).a).toBeNull();
    expect(ask(['7', '--json', 'mergeable']).a).toBeNull();
    expect(ask(['8', '--json', 'state']).a).toBeNull();
    expect(ask(['7', '--json', 'state', '--web']).a).toBeNull();
    expect(ask(['7', '--json', 'state', '--jq', '.state | ascii_downcase']).a).toBeNull();
    expect(ask(['7', '--json', 'author', '--jq', '.author']).a).toBeNull();
    expect(ask(['7', '--json', 'state', '--jq', '.title']).a).toBeNull();
    expect(ask(['7']).a).toBeNull();
    expect(ask(['feature', '--json', 'state']).a).toBeNull();
  });
  test('without viewPrs (no governor) the call goes to GitHub as before', () => {
    expect(localGhAnswer(['pr', 'view', '7', '--json', 'state'], '/w', { git: git().run })).toBeNull();
  });
});
