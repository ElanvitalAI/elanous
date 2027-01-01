// TWIN-ON-MAIN-IS-NOT-A-LOST-TEST (OP 12-31). In 48 hours 41 finished repairs were refused as «test lost» when the fleet pushed them, and
// in 30 of them main held the same file under a name that differed only in upper and lower case (#62437: the pull request had
// `goal-post-land-core-62297-proof.ts`, main `GOAL-POST-LAND-CORE-62297-PROOF.ts`). The rule against such twins says «keep one», the
// repair took the pull request's copy out, and the lost-test check then refused it: no body could satisfy both, and the work stayed on
// a server.
// Real: the comparison (`lostTest`), asked through real git of a repository that holds both spellings (built without a checkout, so it
// is the same on a disk that cannot hold both). Synthetic: the files and their lines.
//   C1 · a test that is gone is not lost when main holds the same path in another case and that file asks everything the gone one asked;
//   C2 · main's twin may ask more;
//   C3 · a folder spelled in another case on main is found too (the path is looked for folder by folder without case);
//   E1 · a twin that asks less is a lost test, and what it lacks is named: a weaker `expect` is «less», the test's name alone is not enough,
//        also when the matcher stands on the next line of the chain (statements are compared, not lines);
//   E2 · no twin on main, or the same name in another folder: lost as before;
//   E3 · a folder that cannot be listed gives no twin, and a statement whose end cannot be found surely is «less»: lost;
//   U1 · a caller that lists no folders gets the answer of before.
//   TWIN-REPAIR-IS-PUSHED-BY-HQ: the same through HQ's real road for a repair (the conductor's harvest and its push): a repair that
//   takes the pull request's copy out is pushed when main's twin asks the same, and is not when the twin asks less.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lostTest } from '../../../kit/fleet-conductor/light-repair.js';
import { git as worldGit, world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const ASKS = "test('the proof holds', () => {\n  expect(landed()).toBe(1);\n  expect(landed()).toBe(1);\n  expect(owner()).toEqual(['fleet']);\n});\n";
const MORE = ASKS.replace("});\n", "  expect(checked()).toBe(true);\n});\n");
const WEAKER = ASKS.replace("expect(owner()).toEqual(['fleet']);", 'expect(owner()).toBeTruthy();');
const ONCE = ASKS.replace("  expect(landed()).toBe(1);\n  expect(landed()).toBe(1);\n", "  expect(landed()).toBe(1);\n");
const GONE = 'src/ux-sim/sim-world/land/goal-post-land-core-proof.ts', TWIN = 'src/ux-sim/sim-world/land/GOAL-POST-LAND-CORE-PROOF.ts';
const CHAIN = "test('the result', () => {\n  expect(result())\n    .toBe(1);\n});\n";
const CHAIN_ONE_LINE = "test('the result', () => {\n  expect(result()).toBe(1);\n});\n";
const CHAIN_WEAKER = "test('the result', () => {\n  expect(result())\n    .toBeTruthy();\n});\n";
const UNSURE = "test('the result', () => {\n  expect(`one\ntwo`).toBe(text());\n});\n";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TWIN-ON-MAIN-IS-NOT-A-LOST-TEST',
  title: 'A repair that drops the pull request\'s copy of a test main holds under another case is not refused as «test lost»',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo.git');
    mkdirSync(repo, { recursive: true });
    const git = (args: readonly string[], input?: string, env: Record<string, string> = {}): string =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
        { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } }).trim();
    git(['init', '-q', '--bare']);
    /** One commit that holds exactly these files, made without a checkout. */
    const commit = (name: string, files: Record<string, string>): string => {
      const index = join(ctx.universeRoot, `${name}.index`);
      for (const [path, text] of Object.entries(files)) git(['update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', '--stdin'], text)},${path}`], undefined, { GIT_INDEX_FILE: index });
      return git(['commit-tree', git(['write-tree'], undefined, { GIT_INDEX_FILE: index }), '-m', name]);
    };
    const show = (rev: string, path: string): string | null => { try { return execFileSync('git', ['-C', repo, 'show', `${rev}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
    const names = (rev: string, dir: string): string[] => git(['ls-tree', '--name-only', '-z', rev, ...(dir ? ['--', `${dir}/`] : [])]).split('\0').filter(Boolean);
    const other = 'src/part.ts';
    const base = commit('base', { [other]: 'one\n' });
    const from = commit('the pull request', { [other]: 'one\n', [GONE]: ASKS });          // what the pull request brought
    const head = commit('the repair', { [other]: 'one\n' });                              // the repair took its copy out
    const ask = (main: string, list: typeof names | undefined = names): string | null => lostTest(show, { from, head: main, main, base }, [GONE], list);

    // C1 · C2
    const same = commit('main holds the twin', { [other]: 'one\n', [TWIN]: ASKS });
    assert.deepEqual(names(same, 'src/ux-sim/sim-world/land'), [TWIN], 'the repository holds main\'s spelling');
    assert.equal(ask(same), null, 'C1: main holds the twin and asks the same');
    assert.equal(ask(commit('main asks more', { [other]: 'one\n', [TWIN]: MORE })), null, 'C2: main\'s twin may ask more');

    // E1: a weaker expectation, and one copy less of a line asked twice
    assert.equal(ask(commit('main asks less', { [other]: 'one\n', [TWIN]: WEAKER })),
      `a test that is gone: ${GONE} (main has ${TWIN}, and it does not ask: expect(owner()).toEqual(['fleet']);)`, 'E1: a weaker expect in the twin is less');
    assert.equal(ask(commit('main asks once', { [other]: 'one\n', [TWIN]: ONCE })),
      `a test that is gone: ${GONE} (main has ${TWIN}, and it does not ask: expect(landed()).toBe(1);)`, 'E1: one copy less is less');

    // E1: the matcher on the next line of the chain · the same chain written on one line is the same statement
    const chained = commit('the pull request, a chain', { [other]: 'one\n', [GONE]: CHAIN });
    const chain = (main: string): string | null => lostTest(show, { from: chained, head: main, main, base }, [GONE], names);
    assert.equal(chain(commit('main, the weaker chain', { [other]: 'one\n', [TWIN]: CHAIN_WEAKER })),
      `a test that is gone: ${GONE} (main has ${TWIN}, and it does not ask: expect(result()).toBe(1);)`, 'E1: a weaker matcher on the next line is less');
    assert.equal(chain(commit('main, the same chain', { [other]: 'one\n', [TWIN]: CHAIN })), null, 'C1: the same chain is the same');
    assert.equal(chain(commit('main, on one line', { [other]: 'one\n', [TWIN]: CHAIN_ONE_LINE })), null, 'C1: the same statement on one line is the same');

    // C3: main spells a folder in another case
    const folder = 'src/ux-sim/sim-world/Land/GOAL-POST-LAND-CORE-PROOF.ts';
    assert.equal(ask(commit('main, another folder case', { [other]: 'one\n', [folder]: ASKS })), null, 'C3: a folder in another case is found');
    assert.equal(ask(commit('main, another folder case, less', { [other]: 'one\n', [folder]: WEAKER })),
      `a test that is gone: ${GONE} (main has ${folder}, and it does not ask: expect(owner()).toEqual(['fleet']);)`, 'C3: and compared as strictly');

    // E3: a statement whose end cannot be found surely
    const unsure = commit('the pull request, unsure', { [other]: 'one\n', [GONE]: UNSURE });
    const unsureMain = commit('main, unsure too', { [other]: 'one\n', [TWIN]: UNSURE });
    assert.equal(lostTest(show, { from: unsure, head: unsureMain, main: unsureMain, base }, [GONE], names),
      `a test that is gone: ${GONE} (main has ${TWIN}, and what the gone one asked could not be read surely)`, 'E3: not read surely is less');

    // E2: no twin · the same name in another folder
    assert.equal(ask(commit('main has none', { [other]: 'one\n' })), `a test that is gone: ${GONE}`, 'E2: no twin on main');
    assert.equal(ask(commit('another folder', { [other]: 'one\n', 'src/ux-sim/sim-world/fleet/GOAL-POST-LAND-CORE-PROOF.ts': ASKS })), `a test that is gone: ${GONE}`, 'E2: another folder is no twin');

    // E3 · U1
    assert.equal(ask(same, () => { throw new Error('the folder could not be listed'); }), `a test that is gone: ${GONE}`, 'E3: an unread folder gives no twin');
    assert.equal(lostTest(show, { from, head, main: same, base }, [GONE]), `a test that is gone: ${GONE}`, 'U1: a caller that lists nothing gets the answer of before');

    ctx.recorder.event('twin-on-main', { same: ask(same), weaker: ask(commit('again less', { [other]: 'two\n', [TWIN]: WEAKER })) });
    return { ok: true };
  },
}, {
  id: 'TWIN-REPAIR-IS-PUSHED-BY-HQ',
  title: 'HQ pushes a repair that took out the pull request\'s copy of a test main holds under another case, and not when main\'s asks less',
  async run(ctx) {
    const mine = 'src/ux-sim/sim-world/land/twin-proof.ts', mains = 'src/ux-sim/sim-world/land/TWIN-PROOF.ts';
    const seen: Record<string, unknown> = {};
    for (const [name, onMain, goes] of [['same', ASKS, true], ['less', WEAKER, false]] as const) {
      const root = join(ctx.universeRoot, name), w = await world(root, { 7: { branch: 'fleet/seven' } }, undefined, 0), seed = join(root, 'seed');
      // the pull request brought its test under one spelling …
      worldGit(seed, ['fetch', '-q', 'origin']); worldGit(seed, ['checkout', '-q', '--detach', 'origin/fleet/seven']);
      mkdirSync(join(seed, 'src/ux-sim/sim-world/land'), { recursive: true });
      writeFileSync(join(seed, mine), ASKS); worldGit(seed, ['add', '.']); worldGit(seed, ['commit', '-qm', 'its test']); worldGit(seed, ['push', '-q', 'origin', 'HEAD:refs/heads/fleet/seven']);
      // … and main holds the same test under the other
      worldGit(seed, ['checkout', '-q', '--detach', 'origin/main']);
      mkdirSync(join(seed, 'src/ux-sim/sim-world/land'), { recursive: true });
      writeFileSync(join(seed, mains), onMain); worldGit(seed, ['add', '.']); worldGit(seed, ['commit', '-qm', 'main has the twin']); worldGit(seed, ['push', '-q', 'origin', 'HEAD:refs/heads/main']);
      const [x] = w.placed(), was = w.tip('fleet/seven');
      // the repair keeps one: it takes the pull request's copy out
      w.answer(x!, dir => { rmSync(join(dir, mine)); writeFileSync(join(dir, mains), onMain); execFileSync('git', ['-C', dir, 'add', '-A']); worldGit(dir, ['commit', '-qm', 'repair: keep main\'s spelling']); }); await w.harvest();
      seen[name] = { pushed: w.tip('fleet/seven') !== was, row: w.row().status };
      assert.equal(w.tip('fleet/seven') !== was, goes, `${name}: ${goes ? 'the repair is pushed' : 'the repair is not pushed'} · ${JSON.stringify(w.row()).slice(0, 600)}`);
    }
    ctx.recorder.event('twin-repair-by-hq', seen);
    return { ok: true };
  },
}];
