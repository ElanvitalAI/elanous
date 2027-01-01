// MAIN-SUITE-ONCE-A-NIGHT — 12-30: the wide check of each landed PR head ended 42 of 46 times without an answer, and the four-hour sweep of main has
// stood still since 12-24. Now every test of main runs once a night, and every scene, which nothing had run again.
// Real: the desk pass, its files, the shipped job kinds and night policy, the board, the incident door and its mail. Synthetic: three servers and
// what the pieces say.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { noteWideCheck, wideCheckDue } from '../../../kit/gate-desk/cheap-check.js';
import { finish, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, mainSuitePorts } from '../../../kit/gate-desk/live.js';
import { landedPrs, suiteShare, type NightRow } from '../../../kit/gate-desk/main-suite.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { liveWorkingVersion } from '../../../release-loop/working-version.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { syntheticCheckServers } from './background-starts-last.js';

const HOUR = 3_600_000, HOSTS = ['synthetic-1', 'synthetic-2', 'synthetic-3'];
const FILES = Array.from({ length: 200 }, (_, n) => `src/part-${String(n).padStart(3, '0')}.test.ts`);
const PACKS = Array.from({ length: 160 }, (_, n) => `src/ux-sim/worlds/packs/ops/scene-${String(n).padStart(3, '0')}.yaml`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-SUITE-ONCE-A-NIGHT',
  title: 'Every test and scene of main runs once a night, a new failing test gets one repair cell, and an unfinished night says so',
  async run(ctx) {
    const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_PHASE_OFF'], before = keys.map(k => [k, process.env[k]] as const);
    const config = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    const root = join(ctx.universeRoot, `night-${ctx.seed}`), store = liveDeskStore(root), kinds = loadJobKinds(); mkdirSync(root, { recursive: true });
    const first = Math.ceil(Date.now() / (24 * HOUR)) * 24 * HOUR + 13 * HOUR; // 22:00 in Seoul
    Object.assign(process.env, { RESOURCE_FACTS_LEDGER: join(root, 'world.sqlite'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' });
    /** The subjects of main, one a landing; a night sees those that were there when it began. */
    const subjects = ['Start'], seen: Record<number, string> = {};
    const landed = (night: number) => () => landedPrs(seen[night] ??= subjects.join('\n'));
    const pass = (at: number, night: number) => liveDispatch(root, at, { launch: () => process.pid, laneCap: () => 40, sameHead: () => () => null,
      room: lane => (lane === 'cheap-check' ? HOSTS.map(host => ({ host, free: 8 })) : []),
      mainSuite: { ...mainSuitePorts(kinds, root, at), tell: undefined, main: () => String(night).repeat(40), files: () => [...files, 'docs/not-a-test.md'], landed: landed(night) } });
    let files: readonly string[] = FILES;
    const pieces = (night: number) => store.list('main-suite-').filter(j => j.params.main === String(night).repeat(40)).sort((a, b) => Number(a.params.piece) - Number(b.params.piece));
    const rows = (): NightRow[] => readFileSync(join(store.root, 'main-suite.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as NightRow);
    /** One night: begins at 22:00, every piece says which of these tests fail (null = it is lost), and the next pass closes the night. */
    const run = (night: number, failing: readonly string[], lost: number | null = null, late: readonly string[] = [], unable: readonly string[] = []): NightRow => {
      const at = first + (night - 1) * 24 * HOUR; landed(night)(); pass(at, night);
      for (const j of pieces(night)) {
        const i = Number(j.params.piece), mine = suiteShare(files, i, Number(j.params.of));
        const now = store.read(j.key)!; store.write({ ...now, status: 'running', host: 'synthetic-1', startedAt: new Date(at).toISOString() });
        if (i === lost) { finish(store, j.key, j.attempt, { rc: null, why: 'main-suite remote-run-timeout; test file: src/part-005.test.ts', failed: true }, at + HOUR); continue; }
        const path = join(store.root, 'receipts', j.key, 'receipt.json'); mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify({ failures: failing.filter(t => mine.includes(t.split(' > ')[0]!)), ran: mine.length, left: late.filter(f => mine.includes(f)), unable: unable.filter(u => mine.includes(u.split(' > ')[0]!)) }));
        finish(store, j.key, j.attempt, { rc: 0 }, at + HOUR);
      }
      pass(at + 2 * HOUR, night); pass(at + 3 * HOUR, night); // the second look adds nothing
      assert.equal(rows().length, night); return rows().at(-1)!;
    };
    const cells = () => listChecklist(liveWorkingVersion().version).items.filter(c => c.id.startsWith('MAIN-TEST-'));
    const calls = () => readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! }).filter(r => r.key === 'main-suite-unfinished').map(r => [r.state !== 'resolved', r.meta.detail]);
    const t = (n: number, name = 'works') => `${FILES[n]} > ${name}`;
    try {
      setElanousConfigDir(join(root, 'board'), 'programmatic');
      syntheticCheckServers(process.env.RESOURCE_FACTS_LEDGER!, new Date(first).toISOString(), HOSTS);
      // Before 22:00 nothing is asked for. From then on every piece is, and none starts while a landing check waits that no server can take now.
      pass(first - 1, 1); assert.equal(store.list().length, 0);
      const landing = submit(store, kinds, { kind: 'cheap-check', by: 'land-graph-rehome', params: { pr: '7', head: 'c'.repeat(40), main: 'd'.repeat(40), avoid_hosts: '', failed_host: 'synthetic-1' } }, first - 1).job;
      const busy = liveDispatch(root, first, { launch: () => process.pid, laneCap: () => 40, sameHead: () => () => null, room: lane => (lane === 'cheap-check' ? [{ host: 'synthetic-1', free: 8 }] : []),
        mainSuite: { ...mainSuitePorts(kinds, root, first), tell: undefined, main: () => '1'.repeat(40), files: () => [...files], landed: landed(1) } });
      assert.equal(pieces(1).length, 80); assert.equal(busy.launched.length, 0);
      store.write({ ...store.read(landing.key)!, status: 'done', endedAt: new Date(first).toISOString(), result: { rc: 0 } });
      // The lane is quiet: one piece a server, because each asks for a larger box.
      const quiet = pass(first + 1, 1); assert.deepEqual([quiet.launched.length, new Set(quiet.launched.map(l => l.host)).size, quiet.launched.every(l => l.kind === 'main-suite')], [3, 3, true]);

      // Night 1 finds what fails already: known from now on, and no repair for it. What PRs left out before is answered.
      const checked = (pr: number, head: string, file: number, at: number) => noteWideCheck(store, root, { params: { pr: String(pr), head: head.repeat(40), main: 'd'.repeat(40) } }, { selection: { tests: 1, of: 2, cut: true, omitted: [FILES[file]!] } }, at);
      const waiting = () => wideCheckDue(root).map(r => r.pr);
      checked(41, 'e', 9, first - HOUR); subjects.push('Change the parser (#41)', 'Revert "Change the lexer (#43)" by hand');
      // #43 was checked before the night too, but it is still open: this main says nothing about it.
      checked(43, 'a', 9, first - HOUR);
      const one = run(1, [t(3)]); assert.deepEqual([one.first, one.status, one.failing, one.fresh, one.ran], [true, 'finished', 1, [], 200]);
      assert.equal(cells().length, 0); assert.deepEqual(waiting(), [43]);

      // Night 2: one more fails. One cell with its name and the PRs that had left its file out, also #43, which landed after the night that followed its check.
      // #45 left it out too and is still open: it is not named, and its row waits.
      checked(42, 'f', 9, first + 12 * HOUR); checked(45, 'c', 9, first + 12 * HOUR); subjects.push('Change the lexer (#43)', 'Change the printer (#42)');
      const two = run(2, [t(3), t(9)]); assert.deepEqual([two.fresh, two.recorded.length], [[t(9)], 1]);
      assert.equal(cells().length, 1); assert.ok(cells()[0]!.title.includes(t(9)) && cells()[0]!.body!.includes('#43, #42') && !cells()[0]!.body!.includes('#45')); assert.deepEqual(waiting(), [45]);
      // Cut after the verdict row was appended, before its done marker; the next real desk pass must not count it twice.
      const openPath = join(store.root, 'main-suite.json'), open = JSON.parse(readFileSync(openPath, 'utf8'));
      delete open.done; writeFileSync(openPath, JSON.stringify(open));
      pass(first + 28 * HOUR, 2);
      assert.equal(rows().length, 2); assert.equal(cells().length, 1); assert.deepEqual(waiting(), [45]);

      // Night 3: the same two fail, one piece is lost and one had no time for a file. No second cell; the night says that it did not finish,
      // and a landed PR whose test got no answer waits for a night that gives one; #46 has its answer.
      checked(44, 'b', 7, first + 36 * HOUR); checked(46, '9', 8, first + 36 * HOUR); subjects.push('Change the writer (#44)', 'Change the reader (#46)');
      const three = run(3, [t(3), t(9)], 5, [FILES[7]!]); assert.deepEqual([three.status, three.unmeasured.length, three.fresh], ['unfinished', 2, []]);
      assert.equal(cells().length, 1); assert.equal(calls().length, 1); assert.equal(calls()[0]![0], true); assert.deepEqual(waiting(), [45, 44]); assert.match(String(calls()[0]![1]), /2 of 80 pieces without a whole answer · 6\/80: main-suite remote-run-timeout.* · 8\/80: no time left for 1 files, the first is src\/part-007/u);

      // Night 4 finishes, so that failure ends. Seven new ones: five cells now, the other two in the next night.
      const seven = [20, 21, 22, 23, 24, 25, 26].map(n => t(n));
      const four = run(4, [t(3), ...seven]); assert.deepEqual([four.status, four.fresh.length, four.recorded.length, four.left], ['finished', 7, 5, 2]); assert.equal(calls()[0]![0], false); assert.deepEqual(waiting(), [45]);
      const five = run(5, [t(3), ...seven]); assert.deepEqual([five.fresh, five.recorded.length, five.left], [seven.slice(5), 2, 0]); assert.equal(cells().length, 8);

      // t(9) passed in nights 4, 5 and 6: repaired. When it fails again it is new again, with a cell of its own.
      run(6, [t(3)]); const seventh = run(7, [t(3), t(9)]); assert.deepEqual(seventh.fresh, [t(9)]); assert.equal(cells().length, 9);
      assert.equal(new Set(cells().map(c => c.id)).size, 9);

      // The scenes join a run that knows only tests. The first night with them learns what fails; a scene its server cannot measure is no failure of the night.
      const known = join(store.root, 'main-suite-known.json'), { scenes, ...older } = JSON.parse(readFileSync(known, 'utf8')) as Record<string, unknown>; assert.equal(scenes, true); writeFileSync(known, JSON.stringify(older));
      files = [...FILES, ...PACKS]; const scene = (n: number) => `${PACKS[n]} > SCENE-${n}`, tool = `${scene(5)}: tool missing: chromium`;
      const eighth = run(8, [t(3), scene(1), scene(2)], null, [], [tool]); assert.deepEqual([eighth.status, eighth.failing, eighth.fresh, eighth.unable], ['finished', 3, [], [tool]]); assert.equal(cells().length, 9);
      const ninth = run(9, [t(3), scene(1), scene(2), scene(3), scene(5), `${PACKS[5]} > OTHER`]); // scene 5 is measured for the first time; the other one of its pack passed before
      assert.deepEqual([ninth.status, ninth.fresh], ['finished', [scene(3), `${PACKS[5]} > OTHER`]]);
      assert.equal((cells().find(c => c.title.includes(scene(3)))!.doneProof as { command: string }).command, 'eln sim run ops/SCENE-3'); assert.equal(cells().length, 11);
      // A server on which no scene of its piece runs has not measured them.
      const mute = suiteShare(files, 7, 80).filter(f => PACKS.includes(f)).map(f => `${f} > X: no answer: no sandbox here`); assert.equal(mute.length, 2);
      const tenth = run(10, [t(3)], null, [], mute); assert.deepEqual([tenth.status, tenth.unmeasured], ['unfinished', [`8/80: synthetic-1 cannot run scenes: ${mute[0]}`]]);
      ctx.recorder.event('main-suite-nights', { nights: rows().map(r => [r.night, r.status, r.failing, r.recorded.length, r.left]) });
      return { ok: true };
    } catch (e) { return simWorldFailure(String((e as Error).stack ?? e).replace(/\s+/g, ' ').slice(0, 1200)); }
    finally {
      for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v; resetResourceFactsCache();
      resetElanousConfigDir(); if (config) setElanousConfigDir(config, source);
    }
  },
}];
