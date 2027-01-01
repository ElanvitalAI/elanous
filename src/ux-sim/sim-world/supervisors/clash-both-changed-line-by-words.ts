import assert from 'node:assert/strict';
import { clashFaults } from '../../../land-graph/smart-merge/clash-faults.js';
import { patchOf } from '../../../land-graph/smart-merge/block-check.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-BOTH-CHANGED-LINE-BY-WORDS', title: 'Both rewrites keep their words and duplicate lines stay in scope',
  async run(ctx) {
    const check = (base: string, own: string, main: string, out: string, file = 'src/example.ts') => clashFaults(base, { text: own, patch: patchOf(file, base, own) }, { text: main, patch: patchOf(file, base, main) }, out);
    const base = 'type Info = { account: string; oldField: string; other: string };';
    const own = 'type Info = { account: string; oldField: string; other: string; branchField?: string };';
    const main = 'type Info = { account: string; keepsWork?: true; other: string };';
    const both = 'type Info = { account: string; keepsWork?: true; other: string; branchField?: string };';
    assert.deepEqual(check(base, own, main, both), []);
    assert.match(check(base, own, main, own).join(), /main.*keepsWork/u);
    assert.match(check(base, own, main, both.replace('other:', 'oldField: string; other:')).join(), /main.*oldField/u);
    {
    const b = 'printf("hello %s", name);', o = 'printf("hello %s %s", name, branch);', m = 'printf("hello %s %s", name, status);';
    assert.deepEqual(check(b, o, m, 'printf("hello %s %s %s", name, status, branch);'), []);
    assert.deepEqual(check(b, o, m, o), []); // Outside WORD_FOR_WORD: the reader judges it.
    }
    {
    const b = 'printf("hello %s", account);', o = 'printf("hello %s %s", account, branch);', m = 'printf("hello %s %s", account, status);';
    assert.deepEqual(check(b, o, m, 'printf("hello %s %s %s", account, status, branch);'), []);
    assert.match(check(b, o, m, o).join(), /main.*status/u);
    }
    assert.match(check('use(account, old);', 'use(account, old);', 'use(account, newValue);', 'use(account, other);').join(), /word for word/u);
    const line = 'const root = mkdtempSync(prefix);', empty = "test('one', () => {\n});\ntest('two', () => {\n});", one = `test('one', () => {\n${line}\n});\ntest('two', () => {\n});`;
    assert.deepEqual(check(empty, one, one, `test('one', () => {\n${line}\n});\ntest('two', () => {\n${line}\n});`), []);
    assert.match(check(empty, one, one, `test('one', () => {\n${line}\n${line}\n});\ntest('two', () => {\n});`).join(), /stands twice/u);
    assert.match(check(base, own, main, both, 'src/security/auth.ts').join(), /word for word/u);
    assert.match(check('run(limit, 10, x);', 'run(limit, 20, x);', 'run(limit, 30, x);', 'run(limit, 20, 30, x);').join(), /word for word/u);
    assert.match(check('run(permission, allow, x);', 'run(permission, deny, x);', 'run(permission, forbid, x);', 'run(permission, deny, forbid, x);').join(), /word for word/u);
    {
    for (const [root, branch, head] of [
      ['if (account.blocked && ready) act();', 'if (account.blocked && ready) act(branch);', 'if (!account.blocked && ready) act();'],
      ['if (account.open && ready) act();', 'if (account.open && ready) act(branch);', 'if (account.open || ready) act();'],
      ['if (permission.level > wanted) act();', 'if (permission.level > wanted) act(branch);', 'if (permission.level >= wanted) act();'],
    ]) assert.match(check(root!, branch!, head!, branch!).join(), /word for word/u);
    const strip = (s: string) => s.replace(/^\+\+\+ .*$/mu, '+++');
    assert.match(clashFaults(base, { text: own, patch: strip(patchOf('src/plain.ts', base, own)) }, { text: main, patch: strip(patchOf('src/plain.ts', base, main)) }, both).join(), /word for word/u);
    assert.deepEqual(check("pick(first, second, 'slow');", "pick(first, second, 'branch');", "pick(first, second, 'fast');", "pick(first, second, 'branch');"), []);
    }
    {
    for (const [base, own, main] of [
      ['run(account.blocked, ready);', 'run(account.blocked, ready, mine);', 'run(!account.blocked, ready);'],
      ['run(account.open && ready, flag);', 'run(account.open && ready, flag, mine);', 'run(account.open || ready, flag);'],
      ['run(permission.level >= wanted, flag);', 'run(permission.level >= wanted, flag, mine);', 'run(permission.level > wanted, flag);'],
    ]) assert.match(check(base!, own!, main!, own!).join(), /word for word/u);
    const strip = (patch: string) => patch.slice(patch.indexOf('@@'));
    assert.match(clashFaults(base, { text: own, patch: strip(patchOf('src/plain.ts', base, own)) }, { text: main, patch: strip(patchOf('src/plain.ts', base, main)) }, both).join(), /word for word/u);
    assert.deepEqual(check("pick(first, second, 'fast');", "pick(first, second, 'slow');", "pick(first, second, 'quick');", "pick(first, second, 'slow');"), []);
    assert.deepEqual(check('pick(first, second, old);', 'pick(first, second, branch);', 'pick(first, second, main);', 'pick(first, second,\n  branch);'), []);
    }
    return { ok: true };
  },
}];
