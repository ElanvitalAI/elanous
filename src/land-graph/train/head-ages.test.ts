import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { livePrHeadAgeAsync, livePrHeadAgesAsync } from './live.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('many heads and their commit times come with one fetch and are what each PR alone would say', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'head-ages-')); dirs.push(dir);
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  for (const pr of [1, 2, 3]) { writeFileSync(join(dir, 'f'), `${pr}`); git('add', '-A'); git('commit', '-qm', `${pr}`); git('update-ref', `refs/pull/${pr}/head`, 'HEAD'); }
  git('update-ref', 'refs/pull/4/head', git('rev-parse', 'refs/pull/3/head'));   // two PRs of one commit
  git('remote', 'add', 'origin', dir);
  const all = await livePrHeadAgesAsync(dir, [1, 2, 3, 4], 30_000);
  expect(all.size).toBe(4);
  for (const pr of [1, 2, 3, 4]) expect(all.get(pr)).toEqual((await livePrHeadAgeAsync(dir, pr, 30_000))!);
  // one that the remote does not have is left out, as when it is asked alone, and takes no other answer with it: the caller asks only that one again
  expect([...await livePrHeadAgesAsync(dir, [1, 99], 30_000)]).toEqual([[1, all.get(1)!]]);
  expect(await livePrHeadAgeAsync(dir, 99, 30_000)).toBeNull();
  expect((await livePrHeadAgesAsync(dir, [], 30_000)).size).toBe(0);
});
