import { afterAll, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sweepWorkspaceGc, workspaceGcPolicy } from '../../worker/capsule-workspace-gc.js';
import { openWorkspaceStore, workspaceCommand } from '../../worker/capsule-workspace-store.js';
import { loadRoomPolicy, roomTick } from '../../guardian/host-room.js';
import type { SshPort } from '../host-readiness/live.js';
import type { HostFact } from '../resource-facts/types.js';
import { holdAtHq, KEPT, keptWorkTurn } from './kept-at-hq.js';
import { readRemovedFoldersLedger, removedFoldersLedgerPath } from './removed-commit-ledger.js';

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tries = (dir: string, ...args: string[]) => { try { return git(dir, ...args); } catch { return null; } };

/** A server's repository with finished folders, HQ's repository, and the store HQ's own pull of saved work fills. */
function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kept-work-'))); roots.push(root);
  const repo = join(root, 'server/repo'), folders = join(root, 'server/folders'), hq = join(root, 'hq.git'), store = join(root, 'store.git'), state = join(root, 'server/state');
  mkdirSync(folders, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]); writeFileSync(join(repo, 'file'), 'base\n'); writeFileSync(join(repo, '.gitignore'), 'out/\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base'); git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  for (const bare of [hq, store]) { execFileSync('git', ['init', '-q', '--bare', bare]); git(bare, 'fetch', '-q', repo, 'main:refs/remotes/origin/main'); }
  const folder = (name: string) => {
    const path = join(folders, name); git(repo, 'worktree', 'add', '-q', '--detach', path);
    writeFileSync(join(path, 'file'), `${name}\n`); git(path, 'commit', '-qam', name); return { path, id: git(path, 'rev-parse', 'HEAD') };
  };
  const give = (to: string, id: string, name: string) => { git(repo, 'update-ref', 'refs/heads/out', id); git(to, 'fetch', '-q', '--no-tags', repo, `refs/heads/out:${name}`); };
  return { root, repo, folders, hq, store, state, folder, give };
}

test('HQ says «held» only for a commit it has whole, under a name of its own; the store its pull fills counts, and a word that is no commit id is not looked at', async () => {
  const w = world(), here = w.folder('here'), stored = w.folder('stored'), nowhere = w.folder('nowhere'), torn = w.folder('torn');
  w.give(w.hq, here.id, 'refs/heads/work'); w.give(w.store, stored.id, 'refs/spot-checkpoint/s/left-x'); w.give(w.hq, torn.id, 'refs/heads/torn');
  const blob = git(w.hq, 'rev-parse', `${torn.id}:file`); rmSync(join(w.hq, 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  const ids = [here.id, stored.id, nowhere.id, torn.id, 'refs/heads/main', '$(touch x)', here.id.slice(1), 7];
  expect(await holdAtHq({ repo: w.hq, store: w.store, ids, max: 9 })).toEqual({ held: [here.id, stored.id], missing: [nowhere.id], broken: [torn.id], later: 0 });
  expect(git(w.hq, 'for-each-ref', '--format=%(refname)', KEPT).split('\n').sort()).toEqual([here.id, stored.id].sort().map(id => KEPT + id));
  expect(git(w.hq, 'show', `${KEPT}${stored.id}:file`)).toBe('stored');
  // a full round says how many wait, and a second look answers the same
  expect(await holdAtHq({ repo: w.hq, store: w.store, ids, max: 1 })).toEqual({ held: [here.id], missing: [], broken: [], later: 3 });
});

test('60 commits of HQ\'s own main and one that is not merged, in one round: all are held, only the unmerged one gets a name, and a full round makes only unmerged work wait', async () => {
  const w = world(), branch = ['one', 'two'].map(n => w.folder(n));
  for (const b of branch) w.give(w.hq, b.id, `refs/heads/${b.id}`);
  const main = Array.from({ length: 60 }, (_, i) => { git(w.repo, 'commit', '-q', '--allow-empty', '-m', `main ${i}`); return git(w.repo, 'rev-parse', 'HEAD'); });
  w.give(w.hq, main.at(-1)!, 'refs/remotes/origin/main');
  const names = () => git(w.hq, 'for-each-ref', '--format=%(refname)', KEPT);
  expect(await holdAtHq({ repo: w.hq, ids: [...main, branch[0]!.id], max: 1 })).toEqual({ held: [...main, branch[0]!.id], missing: [], broken: [], later: 0 });
  expect(names()).toBe(KEPT + branch[0]!.id);
  // the round is full after the first unmerged one: the second waits, main behind it does not
  expect(await holdAtHq({ repo: w.hq, ids: [...branch.map(b => b.id), ...main], max: 1 })).toEqual({ held: [branch[0]!.id, ...main], missing: [], broken: [], later: 1 });
  expect(names()).toBe(KEPT + branch[0]!.id);
}, 60_000); // not-policy: 60 real commits on a busy server

test('what the store has comes over by its own id: no question reads the names of the store', async () => {
  const w = world(), work = w.folder('stored'), trace = join(w.root, 'trace');
  w.give(w.store, work.id, 'refs/spot-checkpoint/s/left-x');
  const before = process.env.GIT_TRACE2_EVENT; process.env.GIT_TRACE2_EVENT = trace;
  try { expect(await holdAtHq({ repo: w.hq, store: w.store, ids: [work.id], max: 1 })).toEqual({ held: [work.id], missing: [], broken: [], later: 0 }); }
  finally { if (before === undefined) delete process.env.GIT_TRACE2_EVENT; else process.env.GIT_TRACE2_EVENT = before; }
  const commands = readFileSync(trace, 'utf8').trim().split('\n').map(l => JSON.parse(l) as { event: string; name?: string }).filter(e => e.event === 'cmd_name').map(e => e.name);
  expect(commands).toContain('fetch');
  expect(commands.filter(c => c === 'for-each-ref' || c === 'show-ref' || c === 'ls-remote')).toEqual([]);
});

test('in a partial clone, as HQ\'s repository is, a commit whose file was only promised is not whole; the same commit with its file is', async () => {
  const w = world(), work = w.folder('promised'), hq = join(w.root, 'partial.git');
  git(w.repo, 'update-ref', 'refs/heads/work', work.id); git(w.repo, 'config', 'uploadpack.allowFilter', 'true');
  execFileSync('git', ['clone', '-q', '--bare', '--filter=blob:none', `file://${w.repo}`, hq]); git(hq, 'update-ref', 'refs/remotes/origin/main', 'main');
  expect(git(hq, 'config', '--get', 'remote.origin.promisor')).toBe('true');
  const ids = [work.id], look = () => holdAtHq({ repo: hq, ids, max: ids.length });
  expect(await look()).toEqual({ held: [], missing: [], broken: [work.id], later: 0 });
  expect(git(hq, 'for-each-ref', KEPT)).toBe('');
  git(hq, 'cat-file', '-p', `${work.id}:file`);   // git fetches the promised file now
  expect(await look()).toEqual({ held: [work.id], missing: [], broken: [], later: 0 });
});

test('a finished folder goes at the sweep after HQ said that it holds its commit; every other folder stays, and so do all when HQ is silent', async () => {
  const w = world(), names = ['whole', 'unknown', 'edited', 'result'] as const;
  const f = Object.fromEntries(names.map(n => [n, w.folder(n)])) as Record<typeof names[number], { path: string; id: string }>;
  for (const n of names) if (n !== 'unknown') w.give(w.hq, f[n].id, `refs/heads/${n}`);
  writeFileSync(join(f.edited.path, 'file'), 'more\n'); mkdirSync(join(f.result.path, 'out')); writeFileSync(join(f.result.path, 'out/result.json'), '{}');
  const policy = workspaceGcPolicy(w.state), later = Date.now() + policy.ttl + policy.grace + 1;
  const sweep = () => { const s = openWorkspaceStore(w.state); try { s.port.registerRoot!(w.folders, 'mission-workdir'); sweepWorkspaceGc(s.port, policy, later); return names.filter(n => existsSync(f[n].path)); } finally { s.close(); } };
  expect(sweep()).toEqual([...names]);
  expect(workspaceCommand('unsaved', w.state)).toEqual({ schema: 'unsaved-work/1', commits: expect.arrayContaining([f.whole.id, f.unknown.id, f.result.id]), stays: [] });
  const said: string[] = [];
  const ssh: SshPort = async (_host, script) => {
    const words = /^bash -lc "eln capsule ws (.+) --json"$/u.exec(script)![1]!.split(' '); said.push(words[0]!);
    return { status: 0, stdout: JSON.stringify(workspaceCommand(words[0]!, w.state, { ids: words.slice(1) })), stderr: '', startMs: 0, endMs: 0 };
  };
  const turn = (o: { ssh?: SshPort; repo?: string } = {}) => keptWorkTurn({ host: 'sim-spot', ssh: o.ssh ?? ssh, at: new Date(0), ms: 1000, max: 9, hold: (ids, max) => holdAtHq({ repo: o.repo ?? w.hq, ids, max }) });
  // HQ's repository cannot be read, or the server does not answer: nothing is said, nothing goes
  expect(await turn({ repo: join(w.root, 'none') })).toMatchObject({ held: 0, missing: 3 });
  expect(await turn({ ssh: async () => ({ status: 1, stdout: '', stderr: "error: unknown command 'unsaved'", startMs: 0, endMs: 0 }) })).toMatchObject({ error: 'unreadable list, exit 1' });
  expect([said, sweep()]).toEqual([['unsaved'], [...names]]);
  expect(await turn()).toMatchObject({ asked: 3, held: 2, missing: 1, broken: 0, later: 0 });
  expect(names.filter(n => existsSync(f[n].path))).toEqual([...names]);   // the answer itself removes nothing
  // Folder and commit are written down before the folder goes. While that line cannot be written, the folder stays and says why.
  const record = removedFoldersLedgerPath(w.state); mkdirSync(dirname(record), { recursive: true }); writeFileSync(record, 'torn\n');
  expect(sweep()).toEqual([...names]);
  expect(git(f.whole.path, 'rev-parse', 'HEAD')).toBe(f.whole.id);
  const refused = openWorkspaceStore(w.state); try { expect(refused.port.row!(f.whole.path)).toBeDefined(); } finally { refused.close(); }
  rmSync(record);
  expect(sweep()).toEqual(['unknown', 'edited', 'result']);
  expect(readRemovedFoldersLedger(record)).toEqual([{ at: expect.any(String), folder: f.whole.path, commit: f.whole.id, where: `hq:${f.whole.id}`, by: 'capsule-workspace', status: 'removed' }]);
  expect(git(w.hq, 'rev-parse', KEPT + f.whole.id)).toBe(f.whole.id);
  // a commit made after the answer is a new one: HQ has not spoken about it
  git(f.unknown.path, 'commit', '-q', '--allow-empty', '-m', 'more'); expect(tries(w.hq, 'cat-file', '-e', git(f.unknown.path, 'rev-parse', 'HEAD'))).toBeNull();
  expect(sweep()).toContain('unknown');
  expect(() => workspaceCommand('held', w.state, { ids: ['main'] })).toThrow('Not a commit id');
});

test('the room pass asks the servers the value names and no other, once in the hour, and writes what came of it; as shipped it asks nobody', async () => {
  const state = mkdtempSync(join(tmpdir(), 'kept-tick-')); roots.push(state);
  const host = (name: string, more: Partial<HostFact> = {}) => ({ host: name, state: 'active', health: 'healthy', roles: ['gate'], tags: ['cloud:gcp'], paid: true, preemptible: true, ...more }) as unknown as HostFact;
  const hosts = [host('sim-a'), host('sim-b'), host('sim-hq', { hq: true }), host('sim-own', { paid: false, preemptible: false, tags: [] })], GB = 2 ** 20;
  const tick = async (kept_work_host: string | null, minutes: number) => {
    const asked: string[] = [], shipped = loadRoomPolicy();
    await roomTick(state, { hosts, ledger: join(state, 'events.jsonl'), now: () => new Date(Date.parse('2026-12-31T00:00:00Z') + minutes * 60_000), policy: kept_work_host === null ? shipped : { ...shipped, kept_work_host },
      hold: async ids => ({ held: ids as string[], missing: [], broken: [], later: 0 }),
      ssh: async (name, script) => {
        const words = /eln capsule ws (.+) --json/u.exec(script)?.[1]?.split(' ');
        if (words) asked.push(`${name} ${words[0]} ${words.length - 1}`);
        const stdout = !words ? `FREE ${900 * GB}\nAVAIL ${40 * GB}\nTOTAL ${990 * GB}\nRAM ${64 * GB}\nSWAP 0\n`
          : JSON.stringify(words[0] === 'unsaved' ? { schema: 'unsaved-work/1', commits: ['a'.repeat(40)] } : { schema: 'held-work/1', held: words.length - 1 });
        return { status: 0, stdout, stderr: '', startMs: 0, endMs: 0 };
      } });
    return asked;
  };
  expect(await tick(null, 0)).toEqual([]);
  expect(await tick('sim-a', 5)).toEqual(['sim-a unsaved 0', 'sim-a held 1']);
  expect(await tick('sim-a', 60)).toEqual([]);
  expect(await tick('*', 65)).toEqual(['sim-a unsaved 0', 'sim-a held 1', 'sim-b unsaved 0', 'sim-b held 1']);
  expect(await tick('sim-hq', 200)).toEqual([]);
  expect(JSON.parse(readFileSync(join(state, 'loop-agents/heal/room.json'), 'utf8')).kept['sim-b']).toMatchObject({ asked: 1, held: 1, missing: 0 });
});
