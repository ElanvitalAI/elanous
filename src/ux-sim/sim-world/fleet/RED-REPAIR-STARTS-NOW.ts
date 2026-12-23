// RED-REPAIR-STARTS-NOW — a red pull request of the fleet gets a light body in the next round: no draw keeps it back, the newest red is read first,
// and a body that made the tests ask for less changes nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lostTest } from '../../../kit/fleet-conductor/light-repair.js';
import { runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { preflightBatchGoal } from '../../../worker/fleet-batch-preflight.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import { git, world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'RED-REPAIR-STARTS-NOW', TEST = 'src/part.test.ts';

/** `n` red pull requests on `hosts` hosts, with the rule that draws new work shut (share 0). */
async function round(root: string, n: number, hosts: number, change: (ledger: { goals: Record<string, Record<string, unknown>> }) => void = () => {}, branch = (i: number) => `fleet/p${i}`) {
  const w = await world(root, Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, { branch: branch(i + 1) }])), undefined, 0), d = w.d(), read: number[] = [], real = d.ports.repairFacts!;
  const path = join(d.dir, 'ledger.json'), ledger = JSON.parse(readFileSync(path, 'utf8')); change(ledger); writeFileSync(path, JSON.stringify(ledger));
  Object.assign(d.ports, {
    hosts: () => Array.from({ length: hosts }, (_, i) => `worker-${i + 1}`),
    openPrs: () => Array.from({ length: n }, (_, i) => { const v = d.ports.prView(i + 1)!; return { number: i + 1, state: v.state, isDraft: true, headRefOid: v.head, headRefName: v.branch, baseRefName: v.base, title: v.title, body: '', labels: [], isCrossRepository: false }; }),
    repairFacts: (t => { read.push(t.pr); return real(t); }) satisfies NonNullable<ConductorPorts['repairFacts']>,
  });
  await runConductorNode('place', { ...d, deferLaunch: false });
  return { w, read, light: w.launches.filter(x => x.kind === 'subagent').flatMap(x => x.goals.map(g => g.id)), all: w.launches.flatMap(x => x.goals.map(g => g.id)) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A red pull request of the fleet is repaired in the next round, and never by asking less of its tests',
  async run(ctx) {
    const at = (name: string) => join(ctx.universeRoot, name);
    // C1 the draw for new work is shut, and every red pull request still gets its light body, each once.
    const a = await round(at('all'), 3, 3);
    assert.deepEqual([a.light.sort(), a.all.length], [['LAND-REPAIR-1', 'LAND-REPAIR-2', 'LAND-REPAIR-3'], 3], a.w.log().slice(-1500));
    // C2 one host, so two are read: the pull request that turned red last comes before the ones that wait longer.
    const b = await round(at('newest'), 4, 1, l => { Object.assign(l.goals['LAND-REPAIR-4']!, { ownPrRefused: 'its pregate is red', at: '2026-12-23T00:00:00.500Z' }); });
    assert.deepEqual([b.read[0], b.read.length, b.light[0]], [4, 2, 'LAND-REPAIR-4'], JSON.stringify([b.read, b.all]));
    // E1 a seat's branches are named by the list: nothing is read for them, and they take no place from the fleet's own.
    const c = await round(at('seats'), 4, 1, undefined, i => i < 4 ? `UX/p${i}` : 'fleet/p4');
    assert.deepEqual([c.read, c.light], [[4], ['LAND-REPAIR-4']], c.w.log().slice(-1500));

    // E2 the body turned the check green by asking less: HQ pushes nothing and a heavier body takes over. With more asked, it is pushed.
    const ways: [string, (dir: string) => void, boolean][] = [
      ['deleted', dir => rmSync(join(dir, TEST)), false],
      ['other value', dir => writeFileSync(join(dir, TEST), "test('one', () => {\n  expect(part()).toBe(2);\n});\n"), false],
      ['more asked', dir => writeFileSync(join(dir, TEST), "test('one', () => {\n  expect(part()).toBe(1);\n  expect(part(2)).toBe(4);\n});\n"), true]];
    for (const [name, edit, goes] of ways) {
      const w = await world(at(name.replace(' ', '-')), { 7: { branch: 'fleet/seven' } }, undefined, 0), seed = join(at(name.replace(' ', '-')), 'seed');
      git(seed, ['fetch', '-q', 'origin']); git(seed, ['checkout', '-q', '--detach', 'origin/fleet/seven']);
      writeFileSync(join(seed, TEST), "test('one', () => {\n  expect(part()).toBe(1);\n});\n"); git(seed, ['add', '.']); git(seed, ['commit', '-qm', 'its test']); git(seed, ['push', '-q', 'origin', 'HEAD:refs/heads/fleet/seven']);
      const [x] = w.placed(), was = w.tip('fleet/seven');
      w.answer(x!, dir => { edit(dir); execFileSync('git', ['-C', dir, 'add', '-A']); git(dir, ['commit', '-qm', 'repair']); }); await w.harvest();
      assert.deepEqual([x?.kind, w.tip('fleet/seven') !== was, w.row().isolationLevel === 'L3'], ['subagent', goes, !goes], `${name}: ${JSON.stringify(w.row())}`);
    }
    // E3 main itself changed the test: taking main's file is no loss, and losing a line that main kept is.
    const files: Record<string, string> = { base: 'expect(a)\nexpect(b)', from: 'expect(a)\nexpect(b)\nexpect(mine)', main: 'expect(b)' };
    const lost = (head: string | null) => lostTest(rev => rev === 'head' ? head : files[rev]!, { from: 'from', head: 'head', main: 'main', base: 'base' }, [TEST, 'src/part.ts'])?.split(':')[0] ?? null;
    assert.deepEqual([lost('expect(b)\nexpect(mine)'), lost('expect(b)'), lost('expect(mine)'), lost(null)], [null, 'what a test asks', 'what a test asks', 'a test that is gone']);
    files.from = files.base!;   // the pull request asks for nothing of its own here: main's file is no loss, and a pattern that is tried is no test
    assert.deepEqual([lost('expect(b)'), lost('')], [null, 'what a test asks']);
    files.from += '\nif (/x/.test(y)) run();'; assert.equal(lost('expect(b)'), null);
    // Main took one of two equal lines: the repair has main's one, and losing that one too is a loss.
    const twice: Record<string, string> = { base: 'expect(a)\nexpect(a)\nx', from: 'expect(a)\nexpect(a)\nx', main: 'expect(a)\ny' };
    const copies = (head: string) => lostTest(rev => rev === 'head' ? head : twice[rev]!, { from: 'from', head: 'head', main: 'main', base: 'base' }, [TEST])?.split(':')[0] ?? null;
    assert.deepEqual([copies('expect(a)\nz'), copies('z')], [null, 'what a test asks']);
    twice.from = 'expect(a)\nx';   // the pull request took one of the two as well: the one both have stays
    assert.deepEqual([copies('expect(a)\nz'), copies('z')], [null, 'what a test asks']);

    // E4 a repair that names only source files is launched: the tests are in its pull request. New work without a test is still refused.
    const refused = (id: string) => preflightBatchGoal({ id, goal: `${id}\n\n## files\nsrc/part.ts\n`, files: ['src/part.ts'], contract: repairCellContract(id, 7, 'pregate-red') }, process.cwd()).error?.includes('test-file') === true;
    assert.deepEqual([refused('LAND-REPAIR-7'), refused('NEW-WORK-7')], [false, true]);
    return { ok: true };
  },
}];
