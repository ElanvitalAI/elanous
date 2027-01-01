import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deletesFolders, namedTargets, planDelete, takeAgreedDelete, withAgreedDelete } from './folder-delete.js';
import { closedPlaceNote } from './closed-place.js';

test('only a delete that says everything itself has targets', () => {
  expect(namedTargets(`rm -rf a "b c" 'd"e' -- -f`)).toEqual(['a', 'b c', 'd"e', '-f']);
  expect(namedTargets('/bin/rm -r --force 사진/옛날/')).toEqual(['사진/옛날/']);
  for (const command of ['rm -rf', 'rm -rf a*', 'rm -rf a?', 'rm -rf {a,b}', 'rm -rf $A', 'rm -rf "$A"', 'rm -rf `x`', 'rm -rf a; ls', 'rm -rf a & ', 'rm -rf a | cat', 'rm -rf a > b', 'rm -rf a\nls', 'rm -rf a\\ b', 'rm -rf ~other/x', 'rm -rf ..', 'rm -rf a/..', 'rm -rf ./', 'rm -rf ""',
    'sudo rm -rf a', 'xargs rm -rf a', 'rm --no-preserve-root -rf a', 'cd a && rm -rf b', 'A=1 rm -rf a', 'rm -rf [ab]', 'rm -rf "a\\"b"', 'rm -rf "a!b"']) expect([command, namedTargets(command)]).toEqual([command, null]);
  expect([deletesFolders('rm -rf a'), deletesFolders('rm a'), deletesFolders('echo "rm -rf a"')]).toEqual([true, false, false]);
});

test('the plan names the real path and changes with what is in the folder', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'folder-delete-')));
  try {
    mkdirSync(join(dir, `it's`)); writeFileSync(join(dir, `it's`, 'a'), 'abc');
    const plan = () => planDelete(`rm -rf "it's"`, dir), one = await plan();
    if ('refused' in one) throw new Error(one.refused.en);
    expect(one.command).toBe(`rm -rf -- '${dir}/it'\\''s'`); expect(namedTargets(one.command.replace(`'\\''`, `'"'"'`))).toEqual([`${dir}/it's`]); expect(one.files).toBe(1);
    expect(await plan()).toEqual(one);
    writeFileSync(join(dir, `it's`, 'b'), ''); const two = await plan();
    if ('refused' in two) throw new Error(two.refused.en);
    expect(two.print).not.toBe(one.print); expect(two.files).toBe(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a yes is worth one run of exactly this command', async () => {
  expect(takeAgreedDelete('rm -rf a')).toBe(false);
  await withAgreedDelete('rm -rf a', async () => { expect([takeAgreedDelete('rm -rf b'), takeAgreedDelete('rm -rf a'), takeAgreedDelete('rm -rf a')]).toEqual([false, true, false]); });
});

test('the AI hears outright what the closed place did not do', () => {
  expect(closedPlaceNote([], 'rm x || true')).toContain('This delete did NOT happen'); expect(closedPlaceNote([], 'curl -s x >/dev/null || true')).toContain('This send or fetch did NOT happen'); expect(closedPlaceNote([], 'python3 -c "print(1)"')).not.toContain('did NOT happen');
});

test('a plain folder that holds a repository is not called one without version control, and what git did not say is said', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'folder-delete-')));
  try {
    mkdirSync(join(dir, 'all/deep/.git'), { recursive: true }); mkdirSync(join(dir, 'all/bare/objects'), { recursive: true }); mkdirSync(join(dir, 'all/bare/refs')); writeFileSync(join(dir, 'all/bare/HEAD'), 'broken'); mkdirSync(join(dir, 'all/deep/.git/modules/x/.git'), { recursive: true });
    const plan = await planDelete('rm -rf all', dir); if ('refused' in plan) throw new Error(plan.refused.en);
    expect(plan.words.en).toContain('Repositories inside it: 2'); expect(plan.words.en).toContain('bare (versions that are nowhere else: could not be checked)'); expect(plan.words.en).toContain('deep (unsaved changes: could not be checked, versions that are nowhere else: could not be checked)');
    expect(plan.words.ko).toContain('여기에만 있는 기록: 확인 못 했습니다'); expect(plan.words.en).not.toContain('It is not under version control');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
