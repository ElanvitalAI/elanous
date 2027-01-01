import { afterAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadShipToHqPolicy, shipLocal } from './capsule-ship-to-hq.js';
import { workerFleetPolicyPath } from './fleet.js';

const root = mkdtempSync(join(tmpdir(), 'ship-main-')); let n = 0;
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** main: m1 - m2 - m3 · the pull request: p on m1, then `start` = p merged with m1's child m2 (a merge) or p itself. */
function repo(merged: boolean) {
  const cwd = join(root, String(++n)); execFileSync('git', ['init', '-q', '-b', 'main', cwd]);
  const git = (args: readonly string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const save = (file: string, text = `${file}\n`) => { writeFileSync(join(cwd, file), text); git(['add', '-A']); git(['commit', '-qm', file]); return git(['rev-parse', 'HEAD']).trim(); };
  save('m1'); const fork = git(['rev-parse', 'HEAD']).trim(), m2 = save('m2'), m3 = save('m3'), m4 = save('m4');
  git(['checkout', '-q', '--detach', fork]); save('part');
  if (merged) git(['merge', '-q', '--no-edit', m2]);
  const start = git(['rev-parse', 'HEAD']).trim();
  const tracked = (sha: string) => git(['update-ref', 'refs/remotes/origin/main', sha]);
  tracked(m4);
  const ship = (main?: string) => {
    const r = shipLocal({ id: 'x', goalId: 'LAND-REPAIR-7', goal: 'repair', baseSha: start, end: { state: 'done', turns: 1, sessionId: null, reason: 'done', reply: '' },
      policy: loadShipToHqPolicy(workerFleetPolicyPath()), repair: { pr: 7, mark: { trailer: 'Land-Repair', value: 'rro' }, ...(main ? { main } : {}) }, git });
    expect(r.line).toStartWith('CAPSULE_SHIP ');
    return { parents: git(['log', '-1', '--format=%P', r.head!]).trim().split(' '), files: git(['diff', '--name-only', `${m4}...${r.head}`]).trim().split('\n'),
      says: git(['log', '-1', '--format=%(trailers:key=Land-Repair,valueonly)', r.head!]).trim(), clean: git(['status', '--porcelain']).trim() };
  };
  return { git, save, start, m2, m3, m4, tracked, ship };
}

test('the main the folder was started on stays in the history, also when this server knows only an older main', () => {
  const r = repo(true); r.git(['merge', '-q', '--no-edit', r.m3]); r.save('part', 'repaired\n'); r.tracked(r.m2);
  expect(r.ship(r.m3)).toEqual({ parents: [r.start, r.m3], files: ['part'], says: 'rro', clean: '' });
});

test('a newer main that the body merged itself takes the place of the older one', () => {
  const r = repo(true); r.git(['merge', '-q', '--no-edit', r.m3]); r.git(['merge', '-q', '--no-edit', r.m4]); r.save('part', 'repaired\n');
  expect(r.ship(r.m3)).toEqual({ parents: [r.start, r.m4], files: ['part'], says: 'rro', clean: '' });
});

test('a second hand-over of the same folder, after a refusal, keeps the same history', () => {
  const r = repo(true); r.git(['merge', '-q', '--no-edit', r.m3]); r.save('part', 'repaired\n'); r.ship(r.m3);
  r.save('part', 'repaired again\n');
  expect(r.ship(r.m3)).toEqual({ parents: [r.start, r.m3], files: ['part'], says: 'rro', clean: '' });
});

test('a body that left main alone, or put its folder back to the start, stands on the start only', () => {
  const r = repo(true); r.save('part', 'repaired\n');
  expect(r.ship(r.m3)).toEqual({ parents: [r.start], files: ['part'], says: 'rro', clean: '' });
});

test('a start that is no merge keeps the commits of the body as before', () => {
  const r = repo(false); r.git(['merge', '-q', '--no-edit', r.m3]); const own = r.save('part', 'repaired\n');
  expect(r.ship(r.m3)).toEqual({ parents: [own], files: ['part'], says: 'rro', clean: '' });
});
