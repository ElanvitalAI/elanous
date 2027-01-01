import { expect, test } from 'bun:test';
import { patchOf } from './block-check.js';
import { clashFaults } from './clash-faults.js';
import { scopeCount } from './clash-words.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/clash-both-changed-line-by-words.js';

const check = (base: string, own: string, main: string, answer: string, file = 'src/plain.ts') => clashFaults(base, { text: own, patch: patchOf(file, base, own) }, { text: main, patch: patchOf(file, base, main) }, answer);

test('the merged supervisor scene checks both sides', async () => {
  expect(await simWorldScenarios[0]!.run({} as never)).toEqual({ ok: true });
});

test('both sides add fields on a line with account; missing and returned words name the side', () => {
  const base = 'type Info = { account: string; oldField: string; other: string };';
  const main = 'type Info = { account: string; keepsWork?: true; other: string };';
  const own = 'type Info = { account: string; oldField: string; other: string; branchField?: string };';
  const good = 'type Info = { account: string; keepsWork?: true; other: string; branchField?: string };';
  expect(check(base, own, main, good)).toEqual([]);
  expect(check(base, own, main, own).join()).toContain('main added word missing or out of order: keepsWork');
  expect(check(base, own, main, good.replace('other:', 'oldField: string; other:')).join()).toContain('main took out word returned: oldField');
  // An unchanged main line passed the old word-for-word rule.
  expect(check(base, own, main, main)).toEqual([]);
  expect(check(base, own, main, main)).toEqual([]); // main's exact line passed the old rule
});

test('two printf additions may be interleaved but neither may be dropped', () => {
  const base = 'printf("hello %s", name);';
  const main = 'printf("hello %s %s", name, status);';
  const own = 'printf("hello %s %s", name, branch);';
  const both = 'printf("hello %s %s %s", name, status, branch);';
  expect(check(base, own, main, both)).toEqual([]);
  // This line is outside WORD_FOR_WORD and remains reader-judged.
  expect(check(base, own, main, own)).toEqual([]);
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

test('changed operators on guarded words keep the strict rule', () => {
  for (const [base, own, main] of [
    ['if (account.blocked && ready) act();', 'if (account.blocked && ready) act(branch);', 'if (!account.blocked && ready) act();'],
    ['if (account.open && ready) act();', 'if (account.open && ready) act(branch);', 'if (account.open || ready) act();'],
    ['if (permission.level > wanted) act();', 'if (permission.level > wanted) act(branch);', 'if (permission.level >= wanted) act();'],
  ]) expect(check(base!, own!, main!, own!).join()).toContain('word for word');
});

test('unrelated lines remain reader-judged and absent paths are guarded', () => {
  expect(check("pick(first, second, 'slow');", "pick(first, second, 'branch');", "pick(first, second, 'fast');", "pick(first, second, 'branch');")).toEqual([]);
  const base = 'run(account, first, old);', own = 'run(account, first, old, branch);', main = 'run(account, first, fresh);';
  const strip = (s: string) => s.replace(/^\+\+\+ .*$/mu, '+++');
  expect(clashFaults(base, {text: own, patch: strip(patchOf('src/plain.ts', base, own))}, {text: main, patch: strip(patchOf('src/plain.ts', base, main))}, 'run(account, first, fresh, branch);').join()).toContain('word for word');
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
