import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { takeGithubCalls } from './github-block.js';

// The installed gh itself: on an operator's PATH the first `gh` can be a wrapper with its own rules.
const gh = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'].find(p => existsSync(p));
const has = (args: Parameters<typeof spawnSync>) => { const r = spawnSync(...args); return `${r.status} ${r.stdout}${r.stderr}`; };

test.skipIf(!gh)('no way of starting gh reaches GitHub, and each one is counted', () => {
  for (const out of [
    has([gh!, ['api', 'user'], { encoding: 'utf8' }]),
    has([gh!, ['api', 'user'], { encoding: 'utf8', env: { ...process.env, GH_TOKEN: 'a-token-the-test-found' } }]),
    has([gh!, ['pr', 'view', '1', '--repo', 'a/b', '--json', 'title'], { encoding: 'utf8', env: process.env }]),
    has([gh!, ['api', 'user'], { encoding: 'utf8', env: { HOME: '/nowhere', GH_TOKEN: 'a-token-the-test-found' } }]),
    new TextDecoder().decode(Bun.spawnSync([gh!, 'api', 'user'], { stderr: 'pipe' }).stderr),
    new TextDecoder().decode(Bun.spawnSync({ cmd: [gh!, 'api', 'user'], stderr: 'pipe' }).stderr),
    new TextDecoder().decode(Bun.spawnSync({ cmd: [gh!, 'api', 'user'], env: { GH_TOKEN: 'a-token-the-test-found' }, stderr: 'pipe' }).stderr),
  ]) expect(out).toContain('a test called GitHub');
  expect(parseInt(takeGithubCalls() ?? '0')).toBeGreaterThanOrEqual(7);
});

test('fetch to the GitHub API is refused and counted', async () => {
  for (const url of ['https://api.github.com/user', 'https://api.github.com', 'https://uploads.github.com', new Request('https://API.github.com:443/x')])
    await expect(fetch(url)).rejects.toThrow('a test called GitHub');
  expect(takeGithubCalls()).toStartWith('4 call(s) to the real GitHub: fetch https://api.github.com/user');
});

test('a test that calls GitHub and swallows the answer is red', () => {
  const dir = mkdtempSync(join(tmpdir(), 'github-block-')), file = join(dir, 'quiet.test.ts');
  try {
    writeFileSync(file, `import { test } from 'bun:test';\ntest('quiet', async () => { await fetch('https://api.github.com/user').catch(() => {}); });\ntest('after it', () => {});\n`);
    const run = spawnSync(process.execPath, ['test', file], { cwd: join(import.meta.dir, '..'), encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('TESTS-NEVER-CALL-GITHUB: 1 call(s)');
    expect(run.stderr).toContain('1 pass');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test.skipIf(!gh)('a token the test process was started with does not open a way out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'github-block-')), file = join(dir, 'token.test.ts');
  try {
    writeFileSync(file, `import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
const ask = [${JSON.stringify(gh)}, 'api', 'user'], text = (b: Uint8Array | undefined) => new TextDecoder().decode(b);
test('object form', () => { expect(text(Bun.spawnSync({ cmd: ask, stderr: 'pipe' }).stderr)).toContain('a test called GitHub'); });
test('list form', () => { expect(text(Bun.spawnSync(ask, { stderr: 'pipe' }).stderr)).toContain('a test called GitHub'); });
test('node form', () => { expect(spawnSync(ask[0]!, ask.slice(1), { encoding: 'utf8' }).stderr).toContain('a test called GitHub'); });
`);
    const run = spawnSync(process.execPath, ['test', file], { cwd: join(import.meta.dir, '..'), encoding: 'utf8',
      env: { ...process.env, GH_TOKEN: 'a-token-from-the-start', GITHUB_TOKEN: 'another-token-from-the-start' } });
    expect(run.stderr.match(/TESTS-NEVER-CALL-GITHUB: 1 call\(s\)/g)).toHaveLength(3);   // blocked, counted, and the block's own answer was read
    expect(run.stderr).not.toContain('Expected to contain');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a child started without env gets the variables it got before the block', () => {
  process.env.TESTS_LATER = '1';
  try {
    expect(execFileSync('/usr/bin/env', { encoding: 'utf8' })).toContain('TESTS_LATER');   // node:child_process: the env of now
    expect(new TextDecoder().decode(Bun.spawnSync(['/usr/bin/env']).stdout)).not.toContain('TESTS_LATER');   // Bun's own: the env of the start
  } finally { delete process.env.TESTS_LATER; }
});

const callers = (mark: string): string[] => {
  const found = spawnSync('git', ['grep', '-l', mark, '--', '*.test.ts'], { cwd: join(import.meta.dir, '..'), encoding: 'utf8' });
  expect(found.status).toBeLessThanOrEqual(1);   // git answers 1 when no file has it
  return found.stdout.split('\n').filter(Boolean);
};
test('the files that still call GitHub are named here, and the list only gets shorter', () => {
  expect(callers('^knownGithubCaller();$').length).toBeLessThanOrEqual(26);
  expect(callers('^knownGithubCaller(); and no file has this$')).toEqual([]);   // the day the list is empty
});
