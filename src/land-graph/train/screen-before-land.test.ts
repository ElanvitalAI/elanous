import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { webBuildPath } from './main-web-build.js';
import { screenBeforeLand, screenChanged, type ScreenBuild } from './screen-before-land.js';

test('the merged screen is built beside the landings; only a red one stops the PR', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'screen-before-land-')), root = join(repo, 'state');
  const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
  const commit = (file: string, text: string, from?: string) => {
    if (from) git('checkout', '-q', from);
    mkdirSync(join(repo, file, '..'), { recursive: true }); writeFileSync(join(repo, file), text); git('add', file); git('commit', '-qm', file); return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.invalid');
    const base = commit('apps/pwa/page', 'base'), head = commit('apps/pwa/page', 'page change'), main = commit('other', 'main change', base);
    const landedBeside = commit('other', 'main again', main), landedScreen = commit('apps/pwa/second', 'another page', main);
    let built = 0, end: (r: Awaited<ReturnType<ScreenBuild>>) => void = () => {};
    const build: ScreenBuild = async sha => {
      built++; expect(git('show', `${sha}:apps/pwa/page`)).toBe('page change'); expect(git('show', `${sha}:other`)).toStartWith('main');
      return new Promise(done => { end = done; });
    };
    const look = (pr: number, at = main, h = head) => screenBeforeLand(root, repo, at, { pr, head: h }, build);
    const finish = async (r: Awaited<ReturnType<ScreenBuild>>) => { end(r); await Bun.sleep(0); await Bun.sleep(0); };

    // No screen file: nothing is built and nothing waits.
    expect(look(1, base, main)).toEqual({ go: true }); expect(built).toBe(0);
    // One build runs per exact base and head; even an unrelated landing changes the merged tree.
    expect(look(2)).toHaveProperty('wait'); expect(look(2)).toHaveProperty('wait'); expect(built).toBe(1);
    await finish({ rc: 0, out: '' });
    expect(look(2)).toEqual({ go: true }); expect(look(2, landedBeside)).toHaveProperty('wait'); expect(built).toBe(2);
    await finish({ rc: 0, out: '' }); expect(look(2, landedBeside)).toEqual({ go: true });
    // Two screen PRs that are fine alone: after the first landed, the second is built again.
    expect(look(2, landedScreen)).toHaveProperty('wait'); expect(built).toBe(3);
    await finish({ rc: 1, out: 'Type error: invalid export' });
    expect(look(2, landedScreen)).toEqual({ go: false, red: 'Merged screen build failed:\nType error: invalid export' });
    // A build for the main of before that ends late says nothing about the newer one.
    expect(look(6)).toHaveProperty('wait'); const late = end;
    expect(look(6, landedScreen)).toHaveProperty('wait'); await finish({ rc: 1, out: 'Type error: newer' });
    late({ rc: 0, out: '' }); await Bun.sleep(0); await Bun.sleep(0);
    expect(look(6, landedScreen)).toHaveProperty('red');
    // No server measured it, or a signal ended it: the PR stays held rather than becoming a success.
    for (const [pr, r] of [[3, undefined], [4, { rc: 137, out: 'Killed' }]] as const) {
      expect(look(pr)).toHaveProperty('wait'); await finish(r); expect(look(pr)).toEqual({ go: false, red: 'Merged screen build was not measured' });
    }
    // A broken main does not turn the merged tree's failed build into a success.
    writeJsonAtomic(webBuildPath(root), { commit: main, at: new Date().toISOString(), ok: false, broken: { from: main } });
    expect(look(2, landedScreen)).toEqual({ go: false, red: 'Merged screen build failed:\nType error: invalid export' });
    expect(look(5, 'unknown')).toEqual({ go: false, red: 'Changed screen files could not be read' });
    expect([screenChanged(repo, base, main), screenChanged(repo, base, head)]).toEqual([false, true]);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('a rejected screen build blocks landing rather than becoming a successful merged-tree build', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'screen-build-rejected-')), root = join(repo, 'state');
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (r.status !== 0) throw Error(r.stderr);
    return r.stdout.trim();
  };
  try {
    git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.invalid');
    mkdirSync(join(repo, 'apps/pwa'), { recursive: true });
    writeFileSync(join(repo, 'apps/pwa/page'), 'base');
    git('add', '.'); git('commit', '-qm', 'base'); const main = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'apps/pwa/page'), 'changed');
    git('add', '.'); git('commit', '-qm', 'screen change'); const head = git('rev-parse', 'HEAD');
    let rejectBuild!: (error: Error) => void, calls = 0;
    const build: ScreenBuild = async () => {
      calls++;
      return new Promise((_resolve, reject) => { rejectBuild = reject; });
    };
    const look = () => screenBeforeLand(root, repo, main, { pr: 1, head }, build);
    expect(look()).toHaveProperty('wait');
    expect(look()).toHaveProperty('wait');
    expect(calls).toBe(1);
    rejectBuild(new Error('build server unavailable'));
    await Bun.sleep(0); await Bun.sleep(0);
    expect(look()).toEqual({ go: false, red: 'Merged screen build was not measured' });
    expect(calls).toBe(1);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
