// ENDED-RUN-FOLDERS-GO · test universe: the real collector with its real ledger and real git worktrees, the real page-build pass, the real host table.
// S: on 12-30 a fixed server of 290 GB had 0.8 GB left. C: finished fleet folders were refused for their own debug logs and a linked `node_modules`,
// and 392 finished web builds had no cleaner. Q: do they go on a rented server, and does everything that may be somebody's work stay?
import { readRemovedFoldersLedger, removedFoldersLedgerPath } from '../../../kit/reap/removed-commit-ledger.js';
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { roomTick } from '../../../guardian/host-room.js';
import { endedRunStateOn, loadRoomPolicy, rentedWorker } from '../../../guardian/host-room-table.js';
import { cleanupTold } from '../../../kit/host-readiness/live.js';
import { loadPageBuildPolicy } from '../../../kit/reap/page-builds.js';
import { loadTestFolderPolicy, testFoldersCommand } from '../../../kit/reap/test-folders.js';
import { openWorkspaceStore, workspaceCommand } from '../../../worker/capsule-workspace-store.js';
import { RUN_STATE_ENV } from '../../../worker/ended-run-state.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000; // not-policy: an hour in ms
const SEED = 'sim-world/seed-1-20261226T020300123Z-4711';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-RUN-FOLDERS-GO', title: 'Finished fleet folders and old web builds go on a rented server, and nothing of a person goes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'server'), repo = join(root, 'repo'), work = join(root, 'fleet-work'), state = join(root, 'state'), deps = join(root, 'deps');
    for (const dir of [repo, work, deps]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(deps, 'installed.js'), 'shared');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z', GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z' } }).trim();
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, '.gitignore'), 'node_modules\nlog/\n.elanous/\n.elanous-test/\n*.log\n.env\n*.hb\n*.json\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const put = (tree: string, file: string, text = 'x') => { mkdirSync(dirname(join(tree, file)), { recursive: true }); writeFileSync(join(tree, file), text); };
    let n = 0;
    /** A finished run: the checkout stands on a commit of origin, with what every run writes beside it. */
    const ended = (more?: (tree: string) => void, place = `fc-20261226020${n}-11429${n++}/tree`, owner = 'mission:m') => {
      const tree = join(work, place); mkdirSync(dirname(tree), { recursive: true });
      git(repo, 'worktree', 'add', '--detach', '-q', tree);
      symlinkSync(deps, join(tree, 'node_modules'), 'dir');
      for (const f of ['log/debug-20261226020300.log', '.elanous/debug/chat-20261226.log', ...['cli-spawn/20261226.jsonl', 'identity.json', 'res/reaper/registry.jsonl', 'debug/debug-20261226020300.log', `${SEED}/summary.json`, `${SEED}/A-SCENE/walk.json`, `${SEED}/.universe/A-SCENE/home/auth.json`].map(f => `.elanous-test/${f}`), '.elanous-child-liveness.hb']) put(tree, f);
      more?.(tree);
      const age = (d: string) => { const old = new Date(Date.now() - 48 * HOUR); for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) age(join(d, e.name)); else if (e.isFile()) utimesSync(join(d, e.name), old, old); utimesSync(d, old, old); };
      age(tree);
      const store = openWorkspaceStore(state);
      try {
        store.register(tree, repo, 'mission-workdir', undefined, { owner });
        store.port.put({ ...store.port.row!(tree)!, pid: undefined, state: 'dead', ownerAlive: false, changedAt: Date.now() - 48 * HOUR } as never);
      } finally { store.close(); }
      return tree;
    };
    const plain = ended();
    const stays = {
      result: ended(t => put(t, 'log/results.log', 'what the run found')), deeper: ended(t => put(t, 'src/log/debug-1.log')),
      apiKey: ended(t => put(t, '.elanous-test/api_key.json', '{"k":1}')), unknown: ended(t => put(t, '.elanous-test/cli-spawn/notes.md', 'found it')), strayScene: ended(t => put(t, `.elanous-test/${SEED}/A-SCENE/answer.json`, '{}')),
      key: ended(t => put(t, '.elanous-test/home/auth.json', '{}')), env: ended(t => put(t, '.elanous-test/.env.local', 'A=1')),
      numbered: ended(t => put(t, 'tsconfig.gate-roots.1.2.json', '{}')), edited: ended(t => put(t, 'half.ts', 'not saved')),
      person: ended(undefined, 'my-own/tree'), foreign: ended(undefined, undefined, 'somebody'),
    };
    // A running owner keeps its folder.
    const live = ended(); { const s = openWorkspaceStore(state); try { s.port.put({ ...s.port.row!(live)!, state: 'live', pid: process.pid, ownerAlive: true } as never); } finally { s.close(); } }
    // The folder of this one is gone already: its row must not stay for good.
    const gone = ended(); git(repo, 'worktree', 'remove', '--force', gone);

    const sweep = (told: boolean, platform: NodeJS.Platform = 'linux') => { const before = process.env[RUN_STATE_ENV]; if (told) process.env[RUN_STATE_ENV] = '1'; else delete process.env[RUN_STATE_ENV];
      try { return workspaceCommand('sweep', state, { platform }); } finally { if (before === undefined) delete process.env[RUN_STATE_ENV]; else process.env[RUN_STATE_ENV] = before; } };
    sweep(false);
    assert.ok(existsSync(plain), 'not told: the folder stays as before');
    sweep(true, 'darwin');
    assert.ok(existsSync(plain), 'a Mac that is told: the folder stays');
    sweep(true);
    assert.equal(existsSync(plain), false, 'told: the finished folder goes');
    assert.deepEqual(readRemovedFoldersLedger(removedFoldersLedgerPath(state)).map(l => [l.folder, l.commit, l.where, l.status]), [[plain, git(repo, 'rev-parse', 'HEAD'), 'origin', 'removed']], 'its commit is written down, and no folder that stayed or was gone before is');
    for (const [name, tree] of Object.entries({ ...stays, live })) assert.ok(existsSync(join(tree, '.gitignore')), `${name} must stay`);
    assert.ok(existsSync(join(stays.apiKey, '.elanous-test/api_key.json')) && existsSync(join(stays.unknown, '.elanous-test/cli-spawn/notes.md')));
    const ledger = new Database(join(state, 'capsule-ws/ledger.sqlite'), { readonly: true });
    const why = [stays.apiKey, stays.unknown].map(t => (ledger.query("SELECT reason FROM events WHERE path=? AND kind='refusal' ORDER BY rowid DESC LIMIT 1").get(t) as { reason: string }).reason).join('\n'); ledger.close();
    assert.match(why, /ignored-files: \.elanous-test\/api_key\.json \(file\)/u); assert.match(why, /ignored-files: \.elanous-test\/cli-spawn\/notes\.md \(file\)/u);
    assert.equal(readFileSync(join(deps, 'installed.js'), 'utf8'), 'shared');
    assert.ok(!(workspaceCommand('ls', state) as { path: string }[]).some(r => r.path === gone), 'the row of a folder that is gone goes too');

    // Finished web builds: the newest five, the served one, a young one, one in use and any other name stay.
    const home = join(root, 'home'), now = Date.parse('2026-12-30T14:00:00Z');
    const builds = (copy: string, hours: number[], serve: number, git = true) => {
      const app = join(home, copy, 'apps/pwa'); mkdirSync(join(app, '.pwa-generations'), { recursive: true });
      if (git) put(join(home, copy), '.git', 'gitdir: elsewhere');
      const names = hours.map((h, i) => { const at = now - h * HOUR, name = `${at}-0000000${i}-1111-4222-8333-444444444444`, dir = join(app, '.pwa-generations', name);
        put(dir, 'index.html'); utimesSync(dir, new Date(at), new Date(at)); return name; });
      symlinkSync(join('.pwa-generations', names[serve]!), join(app, 'out'), 'dir');
      return (left = readdirSync(join(app, '.pwa-generations')).sort()) => names.map(x => left.includes(x));
    };
    const old = builds('web', [1, 2, 3, 4, 5, 23.5, 30, 40, 50, 60], 9), notOurs = builds('download', [1, 2, 3, 4, 5, 30, 40], 0, false);
    put(join(home, 'web/apps/pwa/.pwa-generations'), 'previous/index.html');
    // The real pass, by its real command: it names a build first and removes only what it named, an hour later. A root nobody may read stops nothing.
    const shut = join(root, 'aa-shut'); mkdirSync(shut); chmodSync(shut, 0o000);
    const policy = { ...loadPageBuildPolicy(), roots: [shut, home] }, used = `cwd=/x/${now - 40 * HOUR}-00000007-1111-4222-8333-444444444444`;
    const said: string[] = [], command = async (o: Parameters<typeof testFoldersCommand>[0], at: Parameters<typeof testFoldersCommand>[1]) => {
      const write = process.stdout.write, code = process.exitCode;
      process.stdout.write = ((s: string) => { said.push(s); return true; }) as never;
      try { await testFoldersCommand({ ...o, json: true }, { pageBuildPolicy: policy, databases: (() => ({ removed: [], kept: 0 })) as never, ...at }); } finally { process.stdout.write = write; process.exitCode = code; }
      return JSON.parse(said.at(-1)!) as { folders: string[]; pageBuilds?: { removed: string[]; kept: Record<string, number>; refused?: string } };
    };
    const none = { ...loadTestFolderPolicy(), roots: [], work_roots: undefined, sim_roots: undefined };
    const pass = async (minutes: number, apply = true, inUse = () => used) => (await command({ apply, rented: true }, { stateRoot: join(root, 'builds'), platform: 'linux', policy: none,
      deps: { now: () => now + minutes * HOUR / 60, uid: process.getuid!(), inUse, freeBytes: () => 0 } })).pageBuilds!;
    const all = old();
    assert.deepEqual([(await pass(-90, false)).removed.map(p => basename(p).slice(14, 22)), old()], [['00000006', '00000008'], all], 'a preview names them and removes nothing');
    const first = await pass(0);
    assert.deepEqual([first.removed, first.kept['not listed before'], old()], [[], 2, all], 'the first pass only names them, whatever a preview showed');
    if (process.getuid!() !== 0) assert.equal(first.kept['root could not be read'], 1);
    assert.match((await pass(61, true, () => { throw Error('no answer'); })).refused ?? '', /no answer/);
    assert.deepEqual(old(), all, 'unread processes: nothing goes');
    // 00000005 is a day old by now and was not named: it waits for the next hour.
    const second = await pass(61); chmodSync(shut, 0o700);
    assert.deepEqual([second.removed.length, second.kept['not listed before']], [2, 1]);
    assert.deepEqual(old(), [true, true, true, true, true, true, false, true, false, true]);
    assert.ok(notOurs().every(Boolean) && existsSync(join(home, 'web/apps/pwa/.pwa-generations/previous/index.html')));

    // HQ says it to rented servers only, and the shipped state says it to nobody.
    const shipped = loadRoomPolicy(state), rented = { host: 'r1', hq: false, paid: true, roles: ['hand'] as const, tags: ['cloud:aws', 'billing:ondemand'] }, own = { host: 'm1', hq: false, paid: false, roles: ['hand'] as const, tags: ['billing:owned'] };
    const on = (list: string) => [rented, own].map(h => endedRunStateOn({ ...shipped, ended_run_state_host: list }, h));
    assert.deepEqual([on(shipped.ended_run_state_host ?? 'missing'), on('*'), on('r1,m1')], [[false, false], [true, false], [true, false]]);
    assert.ok(!cleanupTold(rented).join(' ').includes(RUN_STATE_ENV));
    assert.ok(cleanupTold(rented, { ...shipped, ended_run_state_host: '*' }).includes(`${RUN_STATE_ENV}=1`) && !cleanupTold(own, { ...shipped, ended_run_state_host: '*' }).join(' ').includes(RUN_STATE_ENV));
    // Whatever a switch names: a person's or a hand's machine, one with a wrong billing, and every headquarters stay out.
    const never = [own, { ...own, tags: undefined }, { ...rented, hq: true }, { ...rented, roles: [] }, { ...rented, tags: ['cloud:x', 'billing:owned'] }];
    assert.deepEqual([rented, ...never].map(h => rentedWorker(h)), [true, false, false, false, false, false]);
    const asked: string[] = [], at = new Date();
    const fact = (h: object, host: string) => ({ ...h, host, state: 'active', health: 'healthy' }) as never;
    await roomTick(join(root, 'hq'), { hosts: [fact(rented, 'r1'), fact(own, 'm1')], now: () => at, policy: { ...shipped, test_folders_host: 'r1,m1' }, ledger: join(root, 'hq/world.jsonl'),
      ssh: async (host, script) => { if (script.includes('--test-folders')) asked.push(`${host}:${script.includes('--rented')}`);
        return { status: 0, stdout: script.includes('--test-folders') ? '{"schema":"test-folders-answer/1","running":false,"started":true,"last":null}' : 'FREE 400000000\nTOTAL 500000000\nRAM 64000000\nSWAP 8000000\nAVAIL 50000000\n', stderr: '', startMs: 0, endMs: 1 }; } });
    assert.deepEqual(asked.sort(), ['m1:false', 'r1:true']);

    // The pass itself: a new name goes on a rented Linux server only. Without the word, or on a Mac with it, it stays.
    const tmp = join(root, 'tmp'), long = new Date(Date.now() - 9 * HOUR);
    const lay = (name: string, files: Record<string, string>) => { for (const [f, text] of Object.entries(files)) put(join(tmp, name), f, text);
      const age = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) age(join(d, e.name)); else utimesSync(join(d, e.name), long, long); utimesSync(d, long, long); }; age(join(tmp, name)); };
    const repoAt = (url: string) => ({ 'repo/.git/HEAD': 'ref: refs/heads/main', 'repo/.git/config': `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n` });
    lay('harness-wt-aB3xYz', { 'a.txt': 'x' });
    // A repository whose remote lies in the same folder belongs to the test. (The address is written before the look: `origin.git` stands beside `repo`.)
    lay('directive-Qw7eRt', { ...repoAt(join(tmp, 'directive-Qw7eRt/origin.git')), 'origin.git/HEAD': 'ref' });
    const kept = {
      'harness-wt-review': { 'a.txt': 'a word somebody typed' }, 'harness-wt-aB3xYz2': { 'a.txt': 'one letter more' }, 'harness-wt-my-fix': { 'a.txt': 'x' }, 'butler-aB3xYz.old': { 'a.txt': 'x' },
      'directive-aB3xY1': repoAt('git@github.com:x/y.git'), 'directive-aB3xY2': repoAt(repo), 'directive-aB3xY3': repoAt(join(tmp, 'is-gone')),
      'directive-aB3xY4': { 'repo/.git/HEAD': 'ref', 'repo/.git/config': '[include]\n\tpath = /elsewhere\n' }, 'directive-aB3xY5': { 'repo/.git/HEAD': 'ref', 'repo/.git/config': '' },
    };
    for (const [name, files] of Object.entries(kept)) lay(name, files);
    const unread = join(tmp, 'directive-aB3xY5/repo/.git/config'); // its remote cannot be read
    if (process.getuid!() === 0) lay('directive-aB3xY5', repoAt(repo));
    const run = async (o: { rented?: boolean }, platform: NodeJS.Platform) => {
      chmodSync(unread, 0o000);
      const r = await command(o, { stateRoot: join(root, 'pass'), platform, policy: { ...loadTestFolderPolicy(), roots: [tmp], work_roots: undefined, sim_roots: undefined }, deps: { now: Date.now, uid: process.getuid!(), inUse: () => '', freeBytes: () => 0 } }).finally(() => chmodSync(unread, 0o600));
      return [r.folders.map(p => basename(p)).sort(), !!r.pageBuilds];
    };
    assert.deepEqual([await run({}, 'linux'), await run({ rented: true }, 'darwin'), await run({ rented: true }, 'win32'), await run({ rented: true }, 'linux')],
      [[[], false], [[], false], [[], false], [['directive-Qw7eRt', 'harness-wt-aB3xYz'], true]]);
    ctx.recorder.event('ended.folders', { went: ['fleet folder', 'web builds'], stayed: Object.keys(stays) });
    return { ok: true };
  },
}];
