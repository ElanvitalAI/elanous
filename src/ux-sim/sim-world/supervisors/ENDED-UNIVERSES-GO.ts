// ENDED-UNIVERSES-GO · made-up folders, the real clean-up of `eln sim run` and the real test-folder pass.
// S: 12-31 one rented server held 99 GB of ended universes under ~/.cache/simkit. Q: do they go by themselves, and does a running one stay?
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadTestFolderPolicy, processText, runTestFolders } from '../../../kit/reap/test-folders.js';
import { removeEndedUniverses, removeLeftBrowsers, SCENE_BROWSER } from '../../simkit/ended-universes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-31T12:00:00Z'), HOUR = 3_600_000; // not-policy: the scene's clock
const RECEIPT = 'simkit-receipt.json', LIVE = 41;
const name = (pid: number) => `simkit-20261231040000-${pid}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-UNIVERSES-GO', title: 'A universe that ended goes with the next run, its receipt stays, and a running one is not touched',
  async run(ctx) {
    try {
      const cache = join(ctx.universeRoot, 'cache'), parent = join(cache, 'simkit'), person = join(ctx.universeRoot, 'person');
      mkdirSync(person, { recursive: true }); writeFileSync(join(person, 'thesis.md'), 'mine');
      const lay = (folder: string, hours: number, files: Record<string, string>) => {
        for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(parent, folder, f)), { recursive: true }); writeFileSync(join(parent, folder, f), text); utimesSync(join(parent, folder, f), new Date(NOW - hours * HOUR), new Date(NOW - hours * HOUR)); }
      };
      const world = { 'state/big.db': 'x', 'sim-world/r1/summary.json': '{}', 'sim-world/r1/scene/events.jsonl': '{}\n', 'sim-world/r1/.universe/repo/package.json': '{}', 'sim-world/r1/core.bin': 'x' };
      const receipt = (verdict: string) => ({ [RECEIPT]: JSON.stringify({ verdict }) });
      lay(name(1), 3, { ...world, ...receipt('green') });
      lay(name(2), 3, { ...world, ...receipt('red') });
      lay(name(3), 1, { ...world, ...receipt('green') });      // ended an hour ago: somebody may still read it
      lay(name(LIVE), 3, { ...world, ...receipt('green') });   // its process lives
      lay(name(5), 9, world);                                  // killed before it wrote a receipt
      lay('my-notes', 90, { 'a.txt': 'mine' });
      symlinkSync(person, join(parent, name(1), 'link'));
      chmodSync(join(parent, name(1), 'sim-world/r1/.universe/repo'), 0o555); // packages come read-only
      const o = { now: NOW, platform: 'linux' as const, wait: true, alive: (pid: number) => pid === LIVE };

      // C1 a Mac may be a person's: nothing goes there
      assert.deepEqual(removeEndedUniverses(parent, { ...o, platform: 'darwin' }).removed, []);
      // C2 the two that ended go; the green one keeps its receipt, the red one its logs too
      const first = removeEndedUniverses(parent, o);
      ctx.recorder.event('universes.removed', { ...first, green: readdirSync(join(parent, name(1))), red: readdirSync(join(parent, name(2))).sort() });
      assert.deepEqual(first, { removed: [name(1), name(2)], failed: [] });
      assert.deepEqual(readdirSync(join(parent, name(1))), [RECEIPT]);
      assert.deepEqual([RECEIPT, 'sim-world/r1/summary.json', 'sim-world/r1/scene/events.jsonl', 'state', 'sim-world/r1/.universe', 'sim-world/r1/core.bin'].map(f => existsSync(join(parent, name(2), f))), [true, true, true, false, false, false]);
      // E1 a link is taken away, not what it points at; E2 the young one, the living one and other folders are whole
      assert.ok(existsSync(join(person, 'thesis.md')));
      for (const n of [name(3), name(LIVE), name(5)]) assert.ok(existsSync(join(parent, n, 'state/big.db')), n);
      assert.ok(existsSync(join(parent, 'my-notes/a.txt')));
      // E3 the next run finds nothing to do; one run takes ten at most
      assert.deepEqual(removeEndedUniverses(parent, o).removed, []);
      for (let i = 100; i < 112; i++) lay(name(i), 5, { 'state/a': 'x', ...receipt('green') });
      assert.deepEqual([removeEndedUniverses(parent, o).removed.length, removeEndedUniverses(parent, o).removed.length], [10, 2]);
      // E3b a removal that is under way is not started twice; one that was cut off is
      lay(name(150), 5, { 'state/a': 'x', ...receipt('red'), '.going': '' }); utimesSync(join(parent, name(150), '.going'), new Date(NOW), new Date(NOW));
      const busy = removeEndedUniverses(parent, o).removed;
      assert.deepEqual([busy, removeEndedUniverses(parent, { ...o, now: NOW + HOUR }).removed.includes(name(150)), existsSync(join(parent, name(150), 'state'))], [[], true, false]);
      // E4 a receipt that cannot be read removes nothing
      lay(name(200), 5, { 'state/a': 'x', [RECEIPT]: '{' });
      const broken = removeEndedUniverses(parent, o);
      assert.deepEqual([broken.removed, broken.failed.length, existsSync(join(parent, name(200), 'state/a'))], [[], 1, true]);

      // C4 a browser copy goes at once, also of a run that was killed an hour ago; one of a living or a young run stays, and so does everything beside it
      const copy = `sim-world/r1/.universe/s/${SCENE_BROWSER}/chromium`, beside = 'sim-world/r1/.universe/s/page.html', early = '../early/simkit';
      const put = (pid: number, minutes: number, more: Record<string, string>) => { lay(`${early}/${name(pid)}`, minutes / 60, { [copy]: 'x', [beside]: 'x', ...more }); const t = new Date(NOW - minutes * 60_000); utimesSync(dirname(join(parent, early, name(pid), copy)), t, t); };
      put(301, 1, receipt('green')); put(302, 61, {}); put(303, 20, {}); put(LIVE, 90, receipt('red'));
      const there = () => [301, 302, 303, LIVE].map(pid => [existsSync(join(parent, early, name(pid), copy)), existsSync(join(parent, early, name(pid), beside))]);
      assert.deepEqual(removeLeftBrowsers(join(parent, early), { ...o, platform: 'darwin' }).removed, []);
      const left = removeLeftBrowsers(join(parent, early), o);
      ctx.recorder.event('browsers.removed', { removed: left.removed.length, failed: left.failed, there: there() });
      assert.deepEqual([left.removed.length, left.failed, there()], [2, [], [[false, true], [false, true], [true, true], [true, true]]]);

      // C3 the one without a receipt goes with the finished test folders, by their rule; other names in that folder are never looked at
      lay('../elanous-test-abc', 90, { 'a.txt': 'not a universe' });
      const policy = { ...loadTestFolderPolicy(), roots: [join(ctx.universeRoot, 'no-tmp')], work_roots: [], sim_roots: [cache] };
      const deps = { now: () => Date.now() + 10 * HOUR, uid: process.getuid!(), inUse: () => `/x/${name(LIVE)}/state`, freeBytes: () => 0 };
      const pass = runTestFolders({ apply: true, policy, stateRoot: join(ctx.universeRoot, 'none') }, deps);
      ctx.recorder.event('universes.pass', { removed: pass.folders.length, kept: pass.kept });
      assert.ok(pass.folders.includes(join(parent, name(5))));
      assert.deepEqual([existsSync(join(parent, name(5), 'state')), existsSync(join(parent, name(LIVE), 'state/big.db')), existsSync(join(cache, 'elanous-test-abc/a.txt')), existsSync(join(parent, 'my-notes/a.txt'))], [false, true, true, true]);
      // E5 a process that is only just starting is asked again; one that never answers still stops the pass
      let asked = 0;
      assert.equal(processText(root => ({ status: 0, stdout: !root || ++asked < 3 ? 'UNREAD /proc/9\n' : 'fine\n' })), 'fine\n');
      assert.throws(() => processText(() => ({ status: 0, stdout: 'UNREAD /proc/9\n' })), /not every process/u);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
