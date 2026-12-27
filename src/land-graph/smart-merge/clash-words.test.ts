import { expect, test } from 'bun:test';
import { patchOf } from './block-check.js';
import { clashFaults } from './clash-faults.js';
import { scopeCount } from './clash-words.js';

const check = (base: string, own: string, main: string, answer: string, file = 'src/plain.ts') => clashFaults(base, { text: own, patch: patchOf(file, base, own) }, { text: main, patch: patchOf(file, base, main) }, answer);

test('both sides add fields on a line with account; missing and returned words name the side', () => {
  const base = 'type Info = { account: string; oldField: string; other: string };';
  const main = 'type Info = { account: string; keepsWork?: true; other: string };';
  const own = 'type Info = { account: string; oldField: string; other: string; branchField?: string };';
  const good = 'type Info = { account: string; keepsWork?: true; other: string; branchField?: string };';
  expect(check(base, own, main, good)).toEqual([]);
  expect(check(base, own, main, own).join()).toContain('main added word missing or out of order: keepsWork');
  expect(check(base, own, main, good.replace('other:', 'oldField: string; other:')).join()).toContain('main took out word returned: oldField');
  expect(check(base, own, main, main)).toEqual([]); // main's exact line passed the old rule
});

test('two printf additions may be interleaved but neither may be dropped', () => {
  const base = 'printf("hello %s", account);';
  const main = 'printf("hello %s %s", account, status);';
  const own = 'printf("hello %s %s", account, branch);';
  const both = 'printf("hello %s %s %s", account, status, branch);';
  expect(check(base, own, main, both)).toEqual([]);
  expect(check(base, own, main, own).join()).toContain('main added word missing or out of order: status');
});

test('main-only and guarded or sensitive changes stay strict', () => {
  expect(check('use(account, old);', 'use(account, old);', 'use(account, newValue);', 'use(account, other);').join()).toContain('word for word');
  const base = 'run(account, item, before);', own = 'run(account, item, before, branch);', main = 'run(account, item, after);', both = 'run(account, item, after, branch);';
  expect(check(base, own, main, both, 'src/security/auth.ts').join()).toContain('word for word');
  expect(check('run(limit, 10, x);', 'run(limit, 20, x);', 'run(limit, 30, x);', 'run(limit, 20, 30, x);').join()).toContain('word for word');
  expect(check('run(permission, allow, x);', 'run(permission, deny, x);', 'run(permission, forbid, x);', 'run(permission, deny, forbid, x);').join()).toContain('word for word');
});

test('duplicate line counts only within the same brace scope', () => {
  const line = 'const root = mkdtempSync(prefix);';
  const separate = `test('one', () => {\n${line}\n});\ntest('two', () => {\n${line}\n});`;
  expect(scopeCount(separate, line)).toBe(1);
  expect(scopeCount(`test('one', () => {\n${line}\n${line}\n});`, line)).toBe(2);
  const base = "test('one', () => {\n});\ntest('two', () => {\n});";
  const own = `test('one', () => {\n${line}\n});\ntest('two', () => {\n});`;
  const main = `test('one', () => {\n${line}\n});\ntest('two', () => {\n});`;
  expect(check(base, own, main, separate)).toEqual([]);
  expect(check(base, own, main, `test('one', () => {\n${line}\n${line}\n});\ntest('two', () => {\n});`).join()).toContain('stands twice');
});

test('operators on account, permission and key lines retain the strict rule', () => {
  for (const [base, own, main] of [
    ['run(account.blocked, ready);', 'run(account.blocked, ready, mine);', 'run(!account.blocked, ready);'],
    ['run(account.open && ready, flag);', 'run(account.open && ready, flag, mine);', 'run(account.open || ready, flag);'],
    ['run(permission.level >= wanted, flag);', 'run(permission.level >= wanted, flag, mine);', 'run(permission.level > wanted, flag);'],
    ['run(apiKey === wanted, flag);', 'run(apiKey === wanted, flag, mine);', 'run(apiKey !== wanted, flag);'],
  ]) expect(check(base!, own!, main!, own!).join()).toContain('word for word');
});

test('pathless diffs are guarded and non-sensitive lines retain old behavior', () => {
  const base = 'run(account, one, two);', own = 'run(account, one, two, mine);', main = 'run(account, first, two);', both = 'run(account, first, two, mine);';
  const strip = (patch: string) => patch.slice(patch.indexOf('@@'));
  expect(clashFaults(base, { text: own, patch: strip(patchOf('src/plain.ts', base, own)) }, { text: main, patch: strip(patchOf('src/plain.ts', base, main)) }, both).join()).toContain('word for word');
  expect(check("pick(first, second, 'fast');", "pick(first, second, 'slow');", "pick(first, second, 'quick');", "pick(first, second, 'slow');")).toEqual([]);
  expect(check('pick(first, second, old);', 'pick(first, second, branch);', 'pick(first, second, main);', 'pick(first, second,\n  branch);')).toEqual([]);
});
