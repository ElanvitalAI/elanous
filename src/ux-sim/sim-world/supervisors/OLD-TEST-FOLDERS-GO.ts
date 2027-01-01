// OLD-TEST-FOLDERS-GO · test universe, synthetic servers and folders: the real pass and the real tick.
// S: 12-23 17:10 nine cloud servers held 38,000 folders of finished tests; one had 5,794 of them and 29 GB free.
// Q: nobody went back for them. Do they go by the clock, and does everything that could be somebody's work stay?
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lutimesSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadRoomPolicy, roomTick } from '../../../guardian/host-room.js';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { loadTestFolderPolicy, processText, runTestFolders, type ReadProcesses } from '../../../kit/reap/test-folders.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GB = 2 ** 20; // not-policy: KB in a GB
const NOW = Date.parse('2026-12-23T08:20:00Z'), HOUR = 3_600_000; // not-policy: the scene's clock

/** Every folder in one root, each with the files given, last touched `hours` ago. */
function lay(root: string, folders: Record<string, { hours: number; files: Record<string, string> }>) {
  for (const [name, f] of Object.entries(folders)) {
    const when = new Date(NOW - f.hours * HOUR), dir = join(root, name);
    for (const [file, text] of Object.entries(f.files)) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); }
    const age = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) age(p); else utimesSync(p, when, when); } utimesSync(d, when, when); };
    age(dir);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OLD-TEST-FOLDERS-GO', title: 'Folders finished tests left are removed by the clock, and nothing else is',
  async run(ctx) {
    try {
      const base = join(ctx.universeRoot, 'left'), tmp = join(base, 'tmp'), outside = join(base, 'person'); mkdirSync(tmp, { recursive: true });
      const policy = { ...loadTestFolderPolicy(), roots: [tmp], work_roots: [], sim_roots: [] };
      const deps = (used = '') => ({ now: () => NOW, uid: process.getuid!(), inUse: () => used, freeBytes: () => 0 });
      lay(base, { person: { hours: 90, files: { 'thesis.md': 'mine' } } });
      lay(tmp, {
        'elanous-test-old': { hours: 7, files: { 'state/a.json': '{}', 'node_modules/p/index.js': '1' } },
        'elanous-test-local-repo': { hours: 7, files: { '.git/HEAD': 'ref', '.git/config': '[core]' } },
        'elanous-test-now': { hours: 7, files: { 'a.txt': 'a' } },
        'elanous-test-held': { hours: 7, files: { 'a.txt': 'a' } },
        'elanous-test-login': { hours: 7, files: { 'home/.codex/auth.json': '{"t":1}' } },
        'elanous-test-clone': { hours: 7, files: { 'repo/.git/HEAD': 'ref', 'repo/.git/config': '[remote "origin"]\nurl = https://github.com/x/y' } },
        'elanous-test-tree': { hours: 7, files: { '.git': `gitdir: ${join(outside, '.git/worktrees/t')}` } },
        'cand-rtw-cand-1': { hours: 300, files: { 'a.txt': 'work with another name' } },
        'simkit/simkit-20261223010203-77': { hours: 7, files: { 'simkit-receipt.json': '{}', 'universe/big.db': 'x' } },
      });
      // one file written an hour ago, deep inside; a folder nobody may write to; a link to a person's folder
      utimesSync(join(tmp, 'elanous-test-now/a.txt'), new Date(NOW - HOUR), new Date(NOW - HOUR));
      symlinkSync(outside, join(tmp, 'elanous-test-old/link')); lutimesSync(join(tmp, 'elanous-test-old/link'), new Date(NOW - 7 * HOUR), new Date(NOW - 7 * HOUR));
      const old = new Date(NOW - 7 * HOUR); utimesSync(join(tmp, 'elanous-test-old'), old, old);
      chmodSync(join(tmp, 'elanous-test-old/node_modules/p'), 0o555);

      // C1 the list deletes nothing, and says the same as the pass that does
      const dry = runTestFolders({ apply: false, policy, stateRoot: join(base, 'isolated') }, deps('TMPDIR=/tmp/elanous-test-held\0')), names = () => readdirSync(tmp).sort();
      const all = names(), before = existsSync(join(tmp, 'elanous-test-old/state/a.json'));
      const run = runTestFolders({ apply: true, policy, stateRoot: join(base, 'isolated') }, deps('TMPDIR=/tmp/elanous-test-held\0'));
      ctx.recorder.event('tests.pass', { removed: run.removed, seen: run.seen, kept: run.kept, left: names() });
      assert.deepEqual([before, dry.folders, all.length], [true, run.folders, 9]);
      // C2 the old ones went, a simulation run kept its receipt, and each folder that could be work is still there with its reason
      assert.deepEqual(names(), ['cand-rtw-cand-1', 'elanous-test-clone', 'elanous-test-held', 'elanous-test-login', 'elanous-test-now', 'elanous-test-tree', 'simkit']);
      assert.deepEqual(readdirSync(join(tmp, 'simkit/simkit-20261223010203-77')), ['simkit-receipt.json']);
      assert.deepEqual(run.kept, { 'repository with a GitHub remote': 1, 'in use': 1, 'login or key file': 1, 'used lately': 1, 'worktree of another repository': 1 });
      // E1 the link was removed, not what it points at
      assert.equal(readFileSync(join(outside, 'thesis.md'), 'utf8'), 'mine');
      // E2 a second pass finds nothing left to do; when processes cannot be read, nothing goes
      assert.equal(runTestFolders({ apply: true, policy, stateRoot: join(base, 'isolated') }, deps('elanous-test-held')).removed, 0);
      const blind = runTestFolders({ apply: true, policy, stateRoot: join(base, 'isolated') }, { ...deps(), inUse: () => { throw Error('no /proc'); } });
      assert.deepEqual([blind.removed, /no \/proc/u.test(blind.refused ?? ''), names().includes('elanous-test-held')], [0, true, true]);

      // E3 root's processes show their files to root only. Asked as root, one of them works in the folder: it stays. Root not allowed, or a
      // process that does not answer even then: nothing goes, not even a folder no process we can read names.
      lay(tmp, { 'elanous-test-free': { hours: 7, files: { 'a.txt': 'a' } } });
      const secret = 'sim-value-nobody-may-see', env = `/home/u\nbun\0SIM_API_TOKEN=${secret}\0`; // an environment is read to compare names, never to keep
      const ours = { status: 0, stdout: `${env}\nUNREAD /proc/1\n` };
      const pass = (root: ReturnType<ReadProcesses>) => runTestFolders({ apply: true, policy, stateRoot: join(base, 'isolated') }, { ...deps(), inUse: () => processText(asRoot => asRoot ? root : ours) });
      const refused = [pass({ status: 1, stdout: env }), pass({ status: 0, stdout: `${env}\nUNREAD /proc/41\n` })], shut = refused.map(r => [r.removed, r.refused]);
      const open = pass({ status: 0, stdout: `${env}\n/tmp/elanous-test-held\n` });
      ctx.recorder.event('tests.processes', { shut, removed: open.folders, kept: open.kept });
      assert.deepEqual(shut, [[0, 'processes could not be read: not every process could be read (exit 1)'], [0, 'processes could not be read: not every process could be read (/proc/41)']]);
      assert.deepEqual([open.folders, open.kept['in use']], [[join(tmp, 'elanous-test-free')], 1]);
      // E4 what the pass writes and says, done or refused, holds nothing of an environment
      assert.doesNotMatch(JSON.stringify([...refused, open]), new RegExp(`${secret}|SIM_API_TOKEN`, 'u'));

      // E5 LISTED-BEFORE-DELETED: a pass names a folder first and removes it an hour later at least. A folder that finished after the list stays, and
      // so does one made again under a listed name.
      const dirOf = (name: string) => join(tmp, name), quiet = { hours: 9, files: { 'a.txt': 'a' } };
      lay(tmp, { 'elanous-test-listed': quiet, 'elanous-test-again': quiet });
      const listed = (minutes: number) => {
        const now = NOW + minutes * HOUR / 60, list = openDeletionList(join(base, 'listed.json'), new Date(now), 60);
        const r = runTestFolders({ apply: true, policy, list, stateRoot: join(base, 'isolated') }, { ...deps('elanous-test-held'), now: () => now }); list.save(); return r;
      };
      const first = listed(0), stood = [first.removed, first.kept['not listed before'], names().includes('elanous-test-listed')];
      renameSync(dirOf('elanous-test-again'), join(base, 'moved')); lay(tmp, { 'elanous-test-again': quiet, 'elanous-test-later': quiet });
      const early = listed(59).removed, second = listed(60).folders;
      ctx.recorder.event('tests.listed', { stood, early, removed: second });
      assert.deepEqual([stood, early, second], [[0, 2, true], 0, [dirOf('elanous-test-listed')]]);
      assert.ok(names().includes('elanous-test-again') && names().includes('elanous-test-later'));

      // Body runs use the same pass, with the run name protecting every candidate in it.
      const stateRoot = join(base, 'instance'), runs = join(stateRoot, 'elans/runs');
      const ended = join(runs, 'run-ended/bodies/body-a'), live = join(runs, 'run-live/bodies/body-b');
      const sim = 'simkit/simkit-20261223010203-77';
      lay(ended, { [`tmp/${sim}`]: { hours: 9, files: { 'simkit-receipt.json': '{}', 'universe/data': 'x' } },
        'tmp/elanous-test-github': { hours: 9, files: { '.git/HEAD': 'ref', '.git/config': 'url = https://github.com/a/b' } },
        'tmp/other-name': { hours: 9, files: { 'data': 'x' } }, artifacts: { hours: 9, files: { 'result': 'x' } } });
      lay(live, { 'tmp/elanous-test-live': { hours: 9, files: { 'data': 'x' } } });
      const bodyPolicy = { ...policy, roots: [] };
      const bodyPass = (inUse: () => string) => runTestFolders({ apply: true, policy: bodyPolicy, stateRoot }, { ...deps(), inUse });
      const noRead = bodyPass(() => { throw Error('unreadable'); });
      assert.equal(noRead.removed, 0);
      const cleaned = bodyPass(() => `run-live`);
      assert.equal(cleaned.removed, 1);
      assert.deepEqual(readdirSync(join(ended, 'tmp', sim)), ['simkit-receipt.json']);
      for (const path of [join(ended, 'tmp/elanous-test-github'), join(ended, 'tmp/other-name/data'), join(ended, 'artifacts/result'), join(live, 'tmp/elanous-test-live/data')]) assert.ok(existsSync(path));
      ctx.recorder.event('tests.body-tmp', { removed: cleaned.removed, kept: cleaned.kept, refused: !!noRead.refused });

      // C3 the tick: shipped off · one named server only · every two hours · then every rented server, spots too, never a machine of our own or HQ
      const ledger = join(base, 'events.jsonl');
      const meta: Record<string, Record<string, unknown>> = { 'sim-a': { paid: true, paidApproved: true, tags: ['role:gate', 'cloud:aws'] }, 'sim-b': { paid: true, paidApproved: true, tags: ['role:gate', 'cloud:aws'] },
        'sim-local': { tags: ['role:gate'] }, 'sim-spot': { paid: true, paidApproved: true, preemptible: true, tags: ['role:gate', 'cloud:aws', 'market:spot'] } };
      recordWorldEventsWith(ledger, () => Object.entries(meta).map(([host, m]) => ({ event: 'world-actor' as const, at: new Date(NOW).toISOString(), by: 'sim',
        actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, host, meta: { health: 'healthy', ncpu: 16, ...m } } })));
      const hosts = resolveFacts({ actors: foldWorld(readResourceLedger(ledger), new Date(NOW)).actors, now: new Date(NOW), ledger: null, policy: null }).hosts;
      const root = join(base, 'heal'), file = join(root, 'loop-agents/heal/room.json');
      const tick = async (test_folders_host: string | null, minutes: number, answer = JSON.stringify({ schema: 'test-folders-answer/1', running: false, started: true, last: { removed: 5794 } }), standing = hosts) => {
        const asked: string[] = [], shipped = loadRoomPolicy();
        await roomTick(root, { hosts: standing, ledger, now: () => new Date(NOW + minutes * HOUR / 60), policy: test_folders_host === null ? shipped : { ...shipped, test_folders_host }, hqHost: 'sim-hq', ssh: async (host, script) => {
          if (script.includes('--test-folders')) { asked.push(host); return { status: answer ? 0 : 1, stdout: answer, stderr: '', startMs: NOW, endMs: NOW }; }
          return { status: 0, stdout: `FREE ${900 * GB}\nAVAIL ${40 * GB}\nTOTAL ${990 * GB}\nRAM ${64 * GB}\nSWAP 0\n`, stderr: '', startMs: NOW, endMs: NOW }; } });
        return asked.sort();
      };
      const asked = [await tick(null, 0), await tick('sim-a', 5), await tick('sim-a', 65), await tick('sim-a', 125), await tick('*', 130), await tick('*', 250, ''), await tick(' sim-local, sim-spot ', 380)];
      const tests = JSON.parse(readFileSync(file, 'utf8')).tests;
      ctx.recorder.event('tests.tick', { asked, tests });
      assert.deepEqual(asked, [[], ['sim-a'], [], ['sim-a'], ['sim-b', 'sim-spot'], ['sim-a', 'sim-b', 'sim-spot'], ['sim-local', 'sim-spot']]);
      // a server whose install does not know the word yet says so in the record, and the tick goes on
      assert.match(tests['sim-b'].error, /exit 1/u);
      // a server that ended leaves the record with the next pass, and the lines of the others stand
      const had = JSON.parse(readFileSync(file, 'utf8')) as { kept?: Record<string, unknown> };
      writeFileSync(file, JSON.stringify({ ...had, kept: { 'sim-a': { at: new Date(NOW).toISOString() }, 'sim-spot': { at: new Date(NOW).toISOString() } } }));
      await tick('', 385, undefined, hosts.filter(h => h.host !== 'sim-spot'));
      const stands = JSON.parse(readFileSync(file, 'utf8')) as { tests: Record<string, unknown>; kept: Record<string, unknown> };
      assert.deepEqual([Object.keys(stands.tests).sort(), Object.keys(stands.kept)], [['sim-a', 'sim-b', 'sim-local'], ['sim-a']]);
      assert.deepEqual(stands.tests['sim-b'], tests['sim-b']);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
