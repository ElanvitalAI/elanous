import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Real readers in real processes; only `gh` is a stand-in that behaves like it: no repository named and no checkout → it fails.
const REPO = join(import.meta.dir, '../../../..');
let root: string, state: string, bin: string, log: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'one-copy-')); state = join(root, 'state'); bin = join(root, 'bin'); log = join(root, 'gh.log');
  for (const d of [state, bin, join(root, 'nowhere')]) mkdirSync(d);
  writeFileSync(log, '');
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
case "$*" in *rate_limit*) echo '{}'; exit 0;; esac
echo "$*" >> '${log}'
[ -f '${root}/down' ] && { echo 'HTTP 502' >&2; exit 1; }
case "$*" in *--repo*) echo '[]'; exit 0;; esac
echo 'failed to run git: fatal: not a git repository' >&2; exit 1
`);
  chmodSync(join(bin, 'gh'), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const read = (cwd: string, target: object) => {
  const code = `import { readAllOpenPrs } from '${REPO}/src/kit/work-pull/open-pr-pages.ts';
    try { console.log('ROWS ' + JSON.stringify(readAllOpenPrs(${JSON.stringify(target)}))); } catch (e) { console.log('ERR ' + e.message); }`;
  const { GH_REPO: _, ...env } = process.env;
  const r = spawnSync(process.execPath, ['-e', code], { cwd, encoding: 'utf8', timeout: 50_000,
    env: { ...env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_STATE_DIR: state } });
  return r.stdout.split('\n').find(l => /^(ROWS|ERR) /.test(l)) ?? r.stderr;
};
const asked = () => readFileSync(log, 'utf8').split('\n').filter(l => l.startsWith('pr list'));
const counted = () => JSON.parse(readFileSync(join(state, 'gh-governor/budget-snapshot.json'), 'utf8')).globalUsed;
const outcomes = () => readdirSync(join(state, 'gh-governor/ledger')).flatMap(f => readFileSync(join(state, 'gh-governor/ledger', f), 'utf8')
  .split('\n').filter(Boolean).map(l => JSON.parse(l).o));
const copies = () => readdirSync(join(state, 'gh-governor')).filter(f => /^open-prs-.*\.json$/.test(f));

test('readers with a named repository, a checkout and no checkout at all share one copy and one GitHub read', () => {
  const checkout = join(root, 'checkout'); mkdirSync(checkout);
  spawnSync('git', ['init', '-q', checkout]);
  spawnSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'https://github.com/joosung80/elanous-agent.git']);
  expect(read(join(root, 'nowhere'), { args: [] })).toBe('ROWS []');                                    // the nexus daemon in `/`
  expect(read(join(root, 'nowhere'), { cwd: checkout, args: [] })).toBe('ROWS []');
  expect(read(join(root, 'nowhere'), { args: ['--repo', 'joosung80/elanous-agent'] })).toBe('ROWS []'); // the land graph
  expect(copies()).toEqual(['open-prs-joosung80_elanous-agent.json']);
  expect(asked()).toHaveLength(1);
}, 120000);

test('while the list fails, readers do not each ask again', () => {
  writeFileSync(join(root, 'down'), '');
  const before = Date.now();
  const first = read(join(root, 'nowhere'), { args: [] }), n = asked().length;
  expect(first).toContain('HTTP 502');
  for (let i = 0; i < 3; i++) expect(read(join(root, 'nowhere'), { args: [] })).toContain('last refresh failed');
  expect(asked()).toHaveLength(n);
  expect(counted()).toBe(n); // GitHub answered 502: these calls reached it
  // Past the retry time (the recorded failure is moved back), one reader asks and the answer clears the record.
  const file = join(state, 'gh-governor/open-prs-joosung80_elanous-agent.json.failed');
  writeFileSync(file, JSON.stringify({ at: before - 3_600_000, why: 'old' }));
  rmSync(join(root, 'down'));
  expect(read(join(root, 'nowhere'), { args: [] })).toBe('ROWS []');
  expect(existsSync(file)).toBeFalse();
}, 120000);

test('a checkout that is not on GitHub keeps its own copy, and a call that never left this machine spends no budget', () => {
  const other = join(root, 'other'); mkdirSync(other);
  spawnSync('git', ['init', '-q', other]);
  expect(read(other, { args: [] })).toContain('not a git repository');
  expect(readdirSync(join(state, 'gh-governor')).filter(f => f.includes('elanous-agent'))).toEqual([]);
  expect(asked()).toHaveLength(1);
  expect(outcomes()).toEqual(['local']);
  expect(counted()).toBe(0);
}, 120000);
