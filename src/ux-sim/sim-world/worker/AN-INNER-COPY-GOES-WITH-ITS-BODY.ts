// AN-INNER-COPY-GOES-WITH-ITS-BODY · test universe: the real collector, its ledger and real git work copies of a server, HQ's real store and repository.
// S: a finished folder goes once HQ holds its commit. C: the copy a child harness makes for itself and the folder of a cut-off merge run were in no list
// (01-01: 837 and 202 on 24 servers). Q: do they go by the same rules, and does everything that is somebody's work stay?
// A: they are roots of the same clean-up on the servers HQ names; a commit that only a check checkout has is lent to the fleet's, where HQ fetches it.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRoomPolicy } from '../../../guardian/host-room.js';
import { cleanupTold, type SshPort } from '../../../kit/host-readiness/live.js';
import { holdAtHq, keptWorkTurn } from '../../../kit/reap/kept-at-hq.js';
import { endedRunFiles } from '../../../worker/capsule-workspace-gc.js';
import { workspaceCommand } from '../../../worker/capsule-workspace-store.js';
import { RUN_STATE_ENV, withoutRunState } from '../../../worker/ended-run-state.js';
import { clearEndedHeadMoves, LEFTOVER_ENV } from '../../../worker/leftover-copies.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AN-INNER-COPY-GOES-WITH-ITS-BODY', title: 'The inner work copy of a child harness and the folder of a cut-off merge run go once HQ holds the commit',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spot'), state = join(root, 'state'), tmp = join(root, 'tmp'), deps = join(root, 'deps'), fleet = join(root, 'fleet'), slot = join(root, 'slot'), hq = join(ctx.universeRoot, 'hq.git');
    for (const dir of [state, tmp, deps, fleet]) mkdirSync(dir, { recursive: true });
    const old = new Date(Date.now() - 9 * HOUR);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_DATE: old.toISOString(), GIT_COMMITTER_DATE: old.toISOString() } }).trim();
    git(fleet, 'init', '-q', '-b', 'main');
    writeFileSync(join(fleet, '.gitignore'), 'node_modules\nlog/\nout/\n.elanous/\n.elanous-test/\n.elanous-typecheck-scope-*\n'); writeFileSync(join(fleet, 'old.ts'), 'old\n');
    git(fleet, 'add', '.'); git(fleet, 'commit', '-qm', 'base'); git(fleet, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    // a check slot has its own repository: neither the fleet's checkout nor HQ knows what is made there
    execFileSync('git', ['clone', '-q', '--no-hardlinks', fleet, slot]); execFileSync('git', ['init', '-q', '--bare', hq]); git(hq, 'fetch', '-q', fleet, 'main:refs/remotes/origin/main');

    const age = (at: string): void => {
      for (const e of readdirSync(at, { withFileTypes: true })) if (e.isDirectory()) age(join(at, e.name)); else if (e.isFile()) utimesSync(join(at, e.name), old, old);
      utimesSync(at, old, old);
    };
    const copy = (repo: string, at: string, more?: (at: string) => void, commit = true) => {
      git(repo, 'worktree', 'add', '--detach', '-q', at);
      if (commit) { writeFileSync(join(at, 'made.ts'), `made in ${at}\n`); git(at, 'add', '.'); git(at, 'commit', '-qm', 'work'); }
      symlinkSync(deps, join(at, 'node_modules'), 'dir'); mkdirSync(join(at, 'log')); writeFileSync(join(at, 'log/debug-20261231.log'), 'x');
      more?.(at); age(at); return at;
    };
    const inner = (name: string, more?: (at: string) => void) => copy(fleet, join(state, `worktrees/capsule-5166a04a/${name}.worktrees/self-impl-repair`), more);
    const wt = 'land-graph/smart-merge/wt/50604-1';
    const headMove = (six: string, more?: (at: string) => void, commit = true) => { const dir = join(tmp, `head-move-remote-${six}`); copy(slot, join(dir, wt), more, commit); writeFileSync(join(dir, 'identity.json'), '{}'); utimesSync(dir, old, old); return dir; };
    const go = inner('aaaa1111-001', at => { mkdirSync(join(at, '.elanous-test/logs'), { recursive: true }); writeFileSync(join(at, '.elanous-test/logs/logs.db-wal'), 'x'); writeFileSync(join(at, '.elanous-typecheck-scope-2aba94e1-703e.json'), '{}'); }), edited = inner('aaaa1111-002', at => writeFileSync(join(at, 'half.ts'), 'half done')), result = inner('aaaa1111-003', at => { mkdirSync(join(at, 'out')); writeFileSync(join(at, 'out/result.json'), '{}'); });
    const cut = headMove('Abc123'), running = headMove('Run123'), empty = headMove('Nil123', undefined, false), halfway = headMove('Hlf123', at => writeFileSync(join(at, 'half.ts'), 'half merged'), false);
    const somebody = join(tmp, 'head-move-remote-notes'); mkdirSync(somebody);
    const all = { go, edited, result, cut: join(cut, wt), running: join(running, wt), empty: join(empty, wt), halfway: join(halfway, wt) };
    const there = () => Object.entries(all).filter(([, at]) => existsSync(at)).map(([name]) => name);
    const ports = { tmp: [tmp], named: (dir: string) => dir === running };

    /** What `eln capsule ws sweep` does there. */
    const sweep = (told: boolean) => {
      const before = [process.env[LEFTOVER_ENV], process.env[RUN_STATE_ENV]]; process.env[LEFTOVER_ENV] = told ? '1' : ''; process.env[RUN_STATE_ENV] = '1';
      try { workspaceCommand('sweep', state, { platform: 'linux', leftovers: ports, fleetRepo: fleet }); }
      finally { [LEFTOVER_ENV, RUN_STATE_ENV].forEach((key, i) => { if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i]; }); }
      return there();
    };
    const ssh: SshPort = async (_host, script) => {
      const words = /^bash -lc "eln capsule ws (.+) --json"$/u.exec(script)![1]!.split(' ');
      return { status: 0, stdout: JSON.stringify(workspaceCommand(words[0]!, state, { ids: words.slice(1) })), stderr: '', startMs: 0, endMs: 0 };
    };
    const every = there();
    assert.equal(every.length, 7);
    assert.deepEqual(sweep(false), every, 'a server that is not told looks at none of them');
    // Nothing of their own: the folder of a run that was cut off before it made a commit goes at the first look; all others wait for HQ.
    const waiting = every.filter(n => n !== 'empty');
    assert.deepEqual(sweep(true), waiting);
    const made = git(all.cut, 'rev-parse', 'HEAD'), own = git(go, 'rev-parse', 'HEAD');
    assert.equal(git(fleet, 'cat-file', '-t', made), 'commit', 'the merge commit is where HQ can fetch it');
    // HQ is asked, fetches what it lacks from the fleet's checkout by the id, and says what it holds.
    const turn = await keptWorkTurn({ host: 'sim-spot', ssh, at: new Date(), ms: 1000, max: 50, hold: (ids, max) => holdAtHq({ repo: hq, store: fleet, ids, max }) });
    assert.deepEqual([turn.asked, turn.held, turn.missing], [3, 3, 0], 'the two that may go, and the one with a result: its commit is held as well');
    assert.deepEqual(sweep(true), ['edited', 'result', 'running', 'halfway'], 'only the two whose commit HQ holds went');
    for (const id of [made, own]) assert.equal(git(hq, 'rev-parse', `refs/elanous/reaped/${id}`), id);
    const written = readFileSync(join(state, 'res/reaper/removed-folders.jsonl'), 'utf8');
    assert.ok([made, own].every(id => written.includes(id)), 'each removal was written down with its commit');
    const list = git(slot, 'worktree', 'list');
    assert.deepEqual([all.cut, all.running, all.halfway].map(at => list.includes(at)), [false, true, true], 'the repository dropped just the entry of what went');

    // A new merge run clears what an earlier one left, one folder a start so that it does not wait long, only where nothing is lost.
    const second = headMove('Two123', undefined, false), third = headMove('Tre123');
    const ignored = (at: string, paths: readonly string[]) => withoutRunState(at, undefined, paths, endedRunFiles());
    const starts = [1, 2, 3, 4].map(() => clearEndedHeadMoves(ignored, Date.now(), ports));
    assert.deepEqual([starts.map(s => s.length), starts.flat().sort()], [[1, 1, 1, 0], [cut, empty, second].sort()]);
    assert.deepEqual([running, halfway, third, somebody].map(d => existsSync(d)), [true, true, true, true], 'a running one, an edit, a commit nobody has and a folder with another name stay');
    assert.deepEqual(clearEndedHeadMoves(ignored, Date.now(), { tmp: [tmp], named: () => null }), [], 'programs that cannot be read: nothing goes');

    // As shipped no server is told. Named, it is a rented one where HQ answers too; a machine of our own never.
    const spot = { host: 'sim-spot', preemptible: true, paid: true, roles: ['gate' as const], tags: ['billing:spot'] }, mine = { ...spot, host: 'sim-own', preemptible: false, paid: false, tags: ['billing:owned'] };
    const shipped = loadRoomPolicy(state), told = (h: typeof spot, more: object) => cleanupTold(h, { ...shipped, ...more }).includes(`${LEFTOVER_ENV}=1`);
    const both = { leftover_copies_host: 'sim-spot,sim-own', kept_work_host: 'sim-spot,sim-own' };
    assert.deepEqual([told(spot, {}), told(spot, both), told(spot, { leftover_copies_host: '*' }), told(mine, both)], [false, true, false, false]);
    ctx.recorder.event('leftover.copies', { went: ['go', 'cut', 'empty'], stay: there() });
    return { ok: true };
  },
}];
