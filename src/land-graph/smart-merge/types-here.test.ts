import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneReason, testEnv, testReason, typeErrorsOf, typesOnThisHost } from './tests-here.js';

const line = (at: string, text: string, file = 'src/a.ts'): string => `${file}(${at}): error TS2554: ${text}`;
test('errors are counted by file and message, not by line or union order', () => {
  expect([...typeErrorsOf(`${line('1,2', 'Expected 3 arguments, but got 2.')}\n${line('9,9', 'Expected 3 arguments, but got 2.')}\nnoise`).values()]).toEqual([2]);
  expect([...typeErrorsOf(line('1,1', "Type 'A | B'")).keys()]).toEqual([...typeErrorsOf(line('4,1', "Type 'B | A'")).keys()]);
});
test('an error of the whole program names no line and still counts', () => {
  const casing = "error TS1149: File name '/w/src/a-scene.ts' differs from already included file name '/w/src/A-SCENE.ts' only in casing.";
  expect([...typeErrorsOf(`${line('1,1', 'old')}\n${casing}`, '/w').keys()].at(-1)).toBe("TS1149 File name 'src/a-scene.ts' differs from already included file name 'src/A-SCENE.ts' only in casing.");
});
test('a scene is red for the same reason whatever its time, seed and folder', () => {
  const fail = (n: number, why: string) => `RED x\nFAIL A-SCENE seed ${n} legacy=pass graph=regression ${n * 7}ms · ${why}\n`;
  const same = sceneReason(fail(1, 'no /tmp/one-aB3xYz/src/file.ts after 12 ms, pid 41234'), 'A-SCENE');
  expect(sceneReason(fail(2, 'no /private/tmp/two-Zz9qQ1/src/file.ts after 9 ms, pid 733333'), 'A-SCENE')).toBe(same);
  expect(sceneReason(fail(1, 'no /w/solved/src/file.ts after 12 ms, pid 41234'), 'A-SCENE', ['/w/solved'])).toBe(sceneReason(fail(1, 'no /w/main/src/file.ts after 7 ms, pid 51234'), 'A-SCENE', ['/w/main']));
  // another file, or another count, is another reason
  expect(sceneReason(fail(2, 'no /tmp/two/src/other.ts after 9 ms, pid 733333'), 'A-SCENE')).not.toBe(same);
  expect(sceneReason(fail(1, 'expected 5, observed 6'), 'A-SCENE')).not.toBe(sceneReason(fail(1, 'expected 5, observed 7'), 'A-SCENE'));
  expect(sceneReason(fail(1, 'one thing'), 'A-SCENE')).not.toBe(sceneReason(fail(1, 'another'), 'A-SCENE'));
  expect(sceneReason('Killed', 'A-SCENE')).toBe('');
});
test('a test is red for the same reason when it fails on the same words, not when only its name is the same', () => {
  const run = (line: number, received: number, ms: number) => `src/a.test.ts:\n${line} |   expect(n).toBe(5);\n        ^\nerror: expect(received).toBe(expected)\n\nExpected: 5\nReceived: ${received}\n      at <anonymous> (/w/src/a.test.ts:${line}:3)\n(fail) counts [${ms}.00ms]\n 0 pass\n`;
  expect(testReason(run(3, 6, 12), 'counts')).toBe(testReason(run(40, 6, 900), 'counts'));
  expect(testReason(run(3, 6, 12), 'counts')).not.toBe(testReason(run(3, 7, 12), 'counts'));
  expect(testReason('(pass) counts\n 1 pass', 'counts')).toBe('');
});
test('a message that names the folder of its tree is the same error in both trees', () => {
  const root = mkdtempSync(join(tmpdir(), 'types-here-')), repo = join(root, 'repo'), git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q', repo); writeFileSync(join(repo, 'a'), ''); git('-C', repo, 'add', '.'); git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'main');
    // the checker names the real folder, the caller may know it by another name
    const says = (cwd: string, name = 'Body') => line('3,1', `Return type has or is using name '${name}' from external module "${existsSync(cwd) ? realpathSync(cwd) : cwd}/src/b" but cannot be named.`);
    const ask = (mine: string) => typesOnThisHost(repo, root, cwd => ({ status: 1, out: cwd.endsWith('main-types') ? says(cwd) : says(cwd, mine) }))({ worktree: join(root, 'solved'), main: git('-C', repo, 'rev-parse', 'HEAD') });
    expect(ask('Body').ok).toBe(true);
    // asked by another name of the same folder, and the message has both names
    const alias = join(root, 'alias'); mkdirSync(join(root, 'solved'), { recursive: true }); symlinkSync(join(root, 'solved'), alias);
    const both = (cwd: string) => line('3,1', `'${cwd}/src/a' is not '${realpathSync(cwd)}/src/b'`);
    expect(typesOnThisHost(repo, root, cwd => ({ status: 1, out: both(cwd) }))({ worktree: alias, main: git('-C', repo, 'rev-parse', 'HEAD') }).ok).toBe(true);
    expect(ask('Other')).toMatchObject({ ok: false, why: expect.stringContaining('1 new type error') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('only what main does not have counts, a second one of the same kind too; a check that did not run is no yes', () => {
  const root = mkdtempSync(join(tmpdir(), 'types-here-')), repo = join(root, 'repo'), git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '-q', repo); writeFileSync(join(repo, 'a'), ''); git('-C', repo, 'add', '.'); git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'main');
    const main = git('-C', repo, 'rev-parse', 'HEAD'), old = line('1,1', 'Expected 3 arguments, but got 2.');
    const ask = (mine: string, theirs: string | null) => typesOnThisHost(repo, root, cwd => cwd.endsWith('main-types') ? { status: theirs === null ? null : 1, out: theirs ?? '' } : { status: mine ? 1 : 0, out: mine })({ worktree: join(root, 'solved'), main });
    expect(ask('', null).ok).toBe(true);
    expect(ask(line('7,1', 'Expected 3 arguments, but got 2.'), old).ok).toBe(true);
    expect(ask(`${old}\n${line('8,1', 'Expected 3 arguments, but got 2.')}`, old)).toMatchObject({ ok: false });
    expect(ask('Killed', old)).toMatchObject({ ok: false, unmeasured: true, why: expect.stringContaining('exit 1: Killed') });
    expect(ask(old, null)).toMatchObject({ ok: false, unmeasured: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('test environment keeps NODE_ENV while excluding solver state', () => {
  const keys = ['NODE_ENV', 'ELANOUS_STATE_DIR', 'ELANOUS_CONFIG_DIR', 'ELANOUS_BRAIN_RELAY', 'ELANOUS_UNRELATED'] as const;
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  try {
    delete process.env.NODE_ENV;
    process.env.ELANOUS_STATE_DIR = 'state'; process.env.ELANOUS_CONFIG_DIR = 'config';
    process.env.ELANOUS_BRAIN_RELAY = 'relay'; process.env.ELANOUS_UNRELATED = 'kept';
    const env = testEnv();
    expect(Object.hasOwn(env, 'NODE_ENV')).toBe(true);
    expect(env.NODE_ENV).toBeUndefined();
    expect(env.ELANOUS_STATE_DIR).toBeUndefined(); expect(env.ELANOUS_CONFIG_DIR).toBeUndefined();
    expect(env.ELANOUS_BRAIN_RELAY).toBeUndefined(); expect(env.ELANOUS_UNRELATED).toBe('kept');
    process.env.NODE_ENV = 'test';
    expect(testEnv().NODE_ENV).toBe('test');
  } finally {
    for (const key of keys) { if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key]; }
  }
});
