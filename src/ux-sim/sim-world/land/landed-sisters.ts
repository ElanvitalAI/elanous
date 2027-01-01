// LANDED-SISTERS: the real pass and the real list over a made-up repository. Every open PR starts at the same commit; #100 lands first.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OpenPrRecord } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { landedSistersPass, readSisters, sisterTable } from '../../../land-graph/train/landed-sisters.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'src/ux-sim/sim-world/land/twice-done.ts', PART = 'src/part.ts';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LANDED-SISTERS', title: 'After a landing the open sisters of the same cell are listed with what main still lacks', async run(ctx) {
    const root = join(ctx.universeRoot, `sisters-${ctx.seed}`), repo = join(root, 'repo'); mkdirSync(join(root, 'land-graph'), { recursive: true }); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]): string => { const r = Bun.spawnSync(['git', ...args], { cwd: repo }); assert.equal(r.exitCode, 0, `${args.join(' ')} ${r.stderr}`); return r.stdout.toString().trim(); };
    const commit = async (from: string | null, files: Record<string, string | null>, title: string): Promise<string> => {
      if (from) git('checkout', '-qf', '--detach', from);
      for (const [f, text] of Object.entries(files)) { if (text === null) git('rm', '-q', f); else await Bun.write(join(repo, f), text); }
      git('add', '-A'); git('commit', '-qm', title); return git('rev-parse', 'HEAD');
    };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'sim@example.invalid');
    const base = await commit(null, { [PART]: 'const one = 1;\nconst gone = 0;\n', 'src/old.ts': 'const old = 1;\n', 'src/free.ts': 'const free = 1;\n' }, 'start (#1)');
    const done = { [PART]: 'const one = 1;\nconst two = 2;\n', [SCENE]: 'export const scene = 2;\n' };
    const heads = {
      200: await commit(base, done, 'same work'),
      201: await commit(base, { ...done, [SCENE]: 'export const scene = 3;\n' }, 'only its scene differs'),
      202: await commit(base, { ...done, [PART]: 'const one = 1;\nconst two = 2;\nconst three = 3;\n' }, 'one line more'),
      203: await commit(base, { 'src/free.ts': 'const free = 2;\n' }, 'another cell'),
      204: await commit(base, { [PART]: 'const one = 1;\nconst two = 2;\n', 'src/old.ts': null }, 'takes a file away'),
      205: await commit(base, { ...done, 'src/pic.bin': 'a\0b' }, 'a binary file'),
    };
    let main = await commit(base, done, 'Two is known (TWICE-DONE-CELL) (#100)'); git('update-ref', 'refs/remotes/origin/main', main);
    const pr = (number: number, head: string, files: string[], title: string): OpenPrRecord => ({ number, headRefOid: head, baseRefName: 'main', title, body: '', files: files.map(path => ({ path })) });
    const open = [pr(200, heads[200], [PART, SCENE], 'Again'), pr(201, heads[201], [PART, SCENE], 'Scene'), pr(202, heads[202], [PART, SCENE], 'More'),
      pr(203, heads[203], ['src/free.ts'], 'Free (OTHER-FREE-CELL)'), pr(204, heads[204], [PART, 'src/old.ts'], 'By its cell (TWICE-DONE-CELL)'),
      pr(205, heads[205], [PART, SCENE, 'src/pic.bin'], 'Picture'), pr(206, 'f'.repeat(40), [SCENE], 'Its head is not here')];
    const paths = { stateRoot: root, repo, ledgerFile: join(root, 'land-graph', 'train.jsonl') }, policy = { everySec: 60, windowH: 24, compareMax: 3, linesShown: 3 };
    let now = Date.now(); const pass = async (list = open) => { const r = await landedSistersPass(paths, list, now += 61_000, policy); return r.map(s => s.pr).sort(); };

    assert.deepEqual([(await landedSistersPass(paths, null, now, policy)).length, readSisters(root).at], [0, 0], 'no list of open PRs: nothing is said');
    const news = [...await pass(), ...await pass(), ...await pass()];
    assert.deepEqual(news.sort(), [200, 201, 202, 204, 205], 'each sister is told once, three in one pass, and one that cannot be read holds up no other');
    assert.deepEqual(await landedSistersPass(paths, open, now + 1000, policy), [], 'not again within its time');
    const verdicts = () => Object.fromEntries(Object.values(readSisters(root).rows).map(s => [s.pr, s.verdict]));
    assert.deepEqual(verdicts(), { 200: 'nothing', 201: 'tests-only', 202: 'left', 204: 'left', 205: 'left' }, 'the PR of another cell is not listed');
    assert.deepEqual(readSisters(root).notRead, [206], 'a head that is not here is said to be unread, never «nothing left»');
    assert.deepEqual(readSisters(root).rows[202]!.left, [{ file: PART, missing: 1, of: 3, test: false, lines: ['+ const three = 3;'] }]);
    assert.deepEqual(readSisters(root).rows[204]!.left.map(f => f.file), ['src/old.ts'], 'a file the PR takes away and main still has is left');
    assert.deepEqual(await pass(), [], 'the same answer is no news');

    main = await commit(main, { [PART]: 'const one = 1;\nconst two = 2;\nconst three = 3;\n' }, 'Three (#101)'); git('update-ref', 'refs/remotes/origin/main', main);
    assert.deepEqual([await pass(), verdicts()[202]], [[202], 'nothing'], 'what lands later is seen');
    const head = await commit(heads[200], { 'src/new.ts': 'const more = 1;\n' }, 'goes on');
    const later = open.map(p => p.number === 200 ? pr(200, head, [PART, SCENE, 'src/new.ts'], 'Again') : p);
    assert.deepEqual([await pass(later), verdicts()[200]], [[200], 'left'], 'a new head is read again');
    assert.deepEqual(await pass(later.filter(p => p.number !== 201)), []);
    assert.equal(verdicts()[201], undefined, 'a PR that is closed leaves the list');

    const table = sisterTable(Object.values(readSisters(root).rows)), ledger = () => readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { event: string; pr: number });
    assert.match(table[0]!, /^#20[0-9] [0-9a-f]{40} · landed #100 \(.*\) · nothing left/);
    assert.ok(table.some(l => /^#204 .*left: src\/old\.ts/.test(l)));

    const rest = later.filter(p => p.number !== 201);
    main = await commit(main, { [PART]: 'const one = 1;\nconst two = 2;\n' }, 'Three goes again (#102)'); git('update-ref', 'refs/remotes/origin/main', main);
    assert.deepEqual([await pass(rest), verdicts()[202]], [[202], 'left'], 'main took a line back: «nothing left» is looked at again');
    main = await commit(main, { 'src/free.ts': 'const free = 3;\n' }, 'Only a change (CHANGED-ONLY-CELL) (#103)'); git('update-ref', 'refs/remotes/origin/main', main);
    const more = [...rest, pr(207, await commit(base, { 'src/free.ts': 'const free = 4;\n' }, 'the same cell'), ['src/free.ts'], 'Mine (CHANGED-ONLY-CELL)')];
    assert.deepEqual([await pass(more), readSisters(root).rows[207]?.landed], [[207], 103], 'a landing that adds no file has sisters too');
    const told = ledger();
    assert.ok(told.length === 9 && told.every(r => r.event === 'train.sister'), JSON.stringify(told.map(r => r.pr)));
    assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/heads').split('\n').length, 1, 'nothing was changed in the repository');
    ctx.recorder.event('land.sisters', { listed: table.length });
    return { ok: true };
  },
}];
