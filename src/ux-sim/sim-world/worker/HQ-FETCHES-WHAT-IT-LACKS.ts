// HQ-FETCHES-WHAT-IT-LACKS · test universe: the real room pass of HEAL, real git repositories of two servers and of HQ; only ssh is played by bash.
// S: a server names what its bodies saved, and HQ pulls it. C: on 12-31 that pull went to servers with a batch only; three others held 60 commits for up to
// eight days. Q: does the room pass bring them without a person, add only, keep its bounds, and say what HQ still lacks?
// A: HQ asks for the names, fetches the missing commits by their ids, reads each back, and writes one line with the oldest that is left.
import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { loadRoomPolicy, roomTick, savedWorkSaid } from '../../../guardian/host-room.js';
import type { SshPort } from '../../../kit/host-readiness/live.js';
import { KEPT, holdAtHq } from '../../../kit/reap/kept-at-hq.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000, GB = 2 ** 20, FROM = 'refs/elanous-checkpoint/', PREFIX = 'refs/spot-checkpoint/';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-FETCHES-WHAT-IT-LACKS', title: 'HQ fetches the saved work it lacks from every rented server, and says how old the oldest is that it still lacks',
  async run(ctx) {
    const at = (...p: string[]) => join(ctx.universeRoot, ...p), start = Date.parse('2026-12-31T12:00:00Z');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const tries = (cwd: string, ...args: string[]) => { try { return git(cwd, ...args); } catch { return null; } };
    const hq = at('hq.git'), store = at('store.git'), first = at('sim-idle', 'repo'), state = at('state');
    mkdirSync(first, { recursive: true }); mkdirSync(state, { recursive: true });
    git(first, 'init', '-q', '-b', 'main'); writeFileSync(join(first, 'file'), 'base\n'); git(first, 'add', '.'); git(first, 'commit', '-qm', 'base'); git(first, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    execFileSync('git', ['clone', '-q', '--no-hardlinks', first, at('sim-busy', 'repo')]);
    execFileSync('git', ['init', '-q', '--bare', hq]); git(hq, 'fetch', '-q', first, 'main:refs/remotes/origin/main');
    // As in the house: the store borrows the objects of HQ's repository.
    execFileSync('git', ['init', '-q', '--bare', store]); writeFileSync(join(store, 'objects/info/alternates'), `${join(hq, 'objects')}\n`);
    /** One saved work on a server, so many minutes old, under a name, with or without one. */
    const save = (host: string, name: string | null, minutes: number, bytes = 0): string => {
      const repo = at(host, 'repo'), when = new Date(start - minutes * MIN).toISOString();
      git(repo, 'checkout', '-q', '--detach', 'main'); writeFileSync(join(repo, 'made'), bytes ? randomBytes(bytes) : `${host} ${name} ${minutes}\n`); git(repo, 'add', '.');
      execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', `work ${name}`], { env: { ...process.env, GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when } });
      const id = git(repo, 'rev-parse', 'HEAD'); if (name) git(repo, 'update-ref', `${FROM}${name}`, id); return id;
    };
    const old = save('sim-idle', 'OLD', 8 * 1440), large = save('sim-idle', 'LARGE', 7 * 1440, 3 * 1_048_576), same = save('sim-idle', 'SAME', 60), kept = save('sim-busy', 'KEPT', 30), folder = save('sim-busy', null, 20);
    git(store, 'fetch', '-q', at('sim-busy', 'repo'), `${kept}:${PREFIX}sim-busy/KEPT`);
    // HQ has another commit under a name the server uses: that name keeps it.
    git(store, 'update-ref', `${PREFIX}sim-idle/SAME`, kept);

    const host = (name: string, more: Partial<HostFact> = {}) => ({ host: name, state: 'active', health: 'healthy', roles: ['gate'], tags: ['cloud:gcp'], paid: true, preemptible: true, ...more }) as unknown as HostFact;
    // `sim-idle` takes no work and has no batch.
    const hosts = [host('sim-busy'), host('sim-idle', { roles: [], preemptible: false }), host('sim-own', { paid: false, preemptible: false, tags: ['billing:owned'] }), host('sim-hq', { hq: true })];
    const asked: string[] = [], down = new Set<string>(); let told: string[] = [];
    const ssh: SshPort = async (name, script) => {
      const answer = (status: number | null, stdout: string) => ({ status, stdout, stderr: '', startMs: 0, endMs: 0 });
      const words = /eln capsule ws (.+) --json/u.exec(script)?.[1]?.split(' ');
      if (words?.[0] === 'unsaved') return answer(0, JSON.stringify({ schema: 'unsaved-work/1', commits: [folder] }));
      if (words) { told = words.slice(1); return answer(0, JSON.stringify({ schema: 'held-work/1', held: told.length })); }
      if (!script.startsWith('cd "$HOME/')) return answer(0, `FREE ${900 * GB}\nAVAIL ${40 * GB}\nTOTAL ${990 * GB}\nRAM ${64 * GB}\nSWAP 0\n`);
      asked.push(name);
      if (down.has(name)) return answer(null, '');
      const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, HOME: at(name) } }); return answer(r.status, r.stdout);
    };
    const policy = { ...loadRoomPolicy(state), saved_work_mb: 1, saved_work_commits: 2 };
    // The git command goes to the server of the turn, through a shell that stands in for ssh.
    writeFileSync(at('ssh'), `#!/bin/bash\nfor a in "$@"; do h="$b"; b="$a"; done\ncd "${at()}/$h" && exec bash -c "$b"\n`, { mode: 0o755 });
    const pass = async (minutes: number, more: object = {}) => {
      asked.length = 0; const now = new Date(start + minutes * MIN);
      await roomTick(state, { hosts, ledger: join(state, 'events.jsonl'), now: () => now, ssh, policy: { ...policy, ...more }, savedFrom: { store, repo: 'repo', prefix: PREFIX, from: FROM, gitSsh: at('ssh') }, hold: (ids, max) => holdAtHq({ repo: hq, store, ids, max }) });
      return { asked: [...new Set(asked)].sort(), line: savedWorkSaid(state, now) };
    };
    const named = (name: string) => tries(store, 'rev-parse', '--verify', '-q', `${PREFIX}sim-idle/${name}`);

    assert.equal(savedWorkSaid(state, new Date(start)), 'oldest saved work HQ does not hold: not measured yet');
    assert.deepEqual((await pass(0, { saved_work_every_min: 0 })).asked, [], '0 is off');
    // One pass: the rented servers are asked, also the one without work; HQ itself and a machine of our own are not.
    const one = await pass(5);
    assert.deepEqual(one.asked, ['sim-busy', 'sim-idle']);
    assert.equal(named('OLD'), old); assert.equal(git(store, 'show', `${old}:made`), `sim-idle OLD ${8 * 1440}`, 'the file itself is at HQ');
    assert.equal(named('SAME'), kept, 'a name HQ uses is not replaced'); assert.equal(named(`left-${same.slice(0, 12)}`), same);
    // What is larger than a round is not fetched, and it is the oldest that HQ lacks.
    assert.equal(tries(store, 'cat-file', '-e', large), null); assert.equal(named('LARGE'), null);
    assert.equal(one.line, `oldest saved work HQ does not hold: ${7 * 1440 + 5} minutes, sim-idle (1 commits on 1 servers)`);
    assert.deepEqual((await pass(30)).asked, [], 'once in the hour');
    // A server that does not answer is named, never counted as «nothing».
    down.add('sim-busy'); assert.match((await pass(70)).line, / · not read: sim-busy$/u); down.clear();
    // With room for it the large one comes as well.
    const last = await pass(140, { saved_work_mb: 50 });
    assert.equal(named('LARGE'), large); assert.equal(last.line, 'oldest saved work HQ does not hold: none on 2 servers');

    // The hourly question: a commit that no name on the server holds. HQ lacks it, fetches just this one, and says «held» in the same round, after its own check.
    assert.equal(tries(hq, 'cat-file', '-e', folder), null);
    await pass(210, { kept_work_host: 'sim-busy' });
    assert.deepEqual(told, [folder]); assert.equal(git(hq, 'rev-parse', KEPT + folder), folder); assert.equal(git(hq, 'show', `${folder}:made`), 'sim-busy null 20');
    ctx.recorder.event('saved.work', { brought: ['OLD', 'SAME', 'LARGE'], line: one.line });
    return { ok: true };
  },
}];
