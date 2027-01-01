// 칸: TESTS-NEVER-CALL-GITHUB · SCENE-AUTHOR-E66F0372D07ADF8550CA5186
// Exercise the installed test runner and its actual preload, not a copy of the guard.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TESTS-NEVER-CALL-GITHUB',
  title: 'Test GitHub attempts are blocked and reported',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const gh = ['/usr/bin/gh', '/usr/local/bin/gh', '/opt/homebrew/bin/gh'].find(existsSync);
    if (!gh) return simWorldFailure('installed gh unavailable', 'An absolute gh executable is required');
    const fixture = join(ctx.universeRoot, 'github-attempt.test.ts');
    writeFileSync(fixture, `import { test } from 'bun:test';
import { spawnSync } from 'node:child_process';
test('absolute gh', () => { spawnSync(${JSON.stringify(gh)}, ['api', 'user']); });
test('explicit token', () => { spawnSync(${JSON.stringify(gh)}, ['api', 'user'], { env: { GH_TOKEN: 'synthetic-token', HOME: '/nowhere' } }); });
test('missing env', () => { Bun.spawnSync([${JSON.stringify(gh)}, 'api', 'user']); });
test('ignored fetch', async () => { await fetch('https://api.github.com/sim-scene').catch(() => {}); });
`);
    const result = spawnSync(process.execPath, ['test', fixture], { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, encoding: 'utf8', timeout: 30000 });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('github-attempts', { status: result.status, output });
    if (result.status !== 1 || (output.match(/TESTS-NEVER-CALL-GITHUB: 1 call\(s\)/g) ?? []).length !== 4 || !output.includes('/user') || !output.includes('https://api.github.com/sim-scene')) {
      return simWorldFailure('attempts must fail their tests and name destinations', output.slice(-4000));
    }
    const callers = spawnSync('git', ['grep', '-l', '^knownGithubCaller();$', '--', '*.test.ts'], { cwd: repo, encoding: 'utf8', timeout: 30000 });
    const names = (callers.stdout ?? '').split('\n').filter(Boolean);
    ctx.recorder.event('known-github-callers', { status: callers.status, names });
    if (callers.status !== 0 && callers.status !== 1) return simWorldFailure('could not read known GitHub callers', callers.error?.message ?? callers.stderr ?? 'git grep failed');
    if (names.length !== 12) return simWorldFailure(`expected exactly 12 named callers; found ${names.length}: ${names.join(', ')}`, 'known GitHub callers do not total twelve');
    return { ok: true };
  },
}];
