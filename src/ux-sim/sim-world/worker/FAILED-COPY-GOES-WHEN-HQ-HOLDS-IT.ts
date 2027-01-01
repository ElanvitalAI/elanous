// FAILED-COPY-GOES-WHEN-HQ-HOLDS-IT · test universe: the real collector, ledger and git worktrees of a server, and HQ's real store and repository.
// S: the copy of a failed body stays on its server for three days. C: on 12-31 75 such copies held 51 GB, and nobody asked whether HQ has the work.
// Q: does a copy go after a day when HQ holds its commit, its uncommitted files and the record of the failure, and does every other one stay?
// A: the server makes one commit of the three, HQ's own pull brings it, HQ says it holds it, and only a folder that still gives that id goes.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTold, type SshPort } from '../../../kit/host-readiness/live.js';
import { loadRoomPolicy } from '../../../guardian/host-room.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { holdAtHq, keptWorkTurn } from '../../../kit/reap/kept-at-hq.js';
import { FAILED_COPY_ASKS_ENV, FAILED_COPY_ENV } from '../../../worker/capsule-workspace-gc.js';
import { finishWorkspace, openWorkspaceStore, workspaceCommand } from '../../../worker/capsule-workspace-store.js';
import { failedCopies, RECORD } from '../../../worker/failed-copy.js';
import { loadSpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAILED-COPY-GOES-WHEN-HQ-HOLDS-IT', title: 'The copy of a failed body goes after a day once HQ holds all of it, and stays by name when it does not',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spot'), repo = join(root, 'repo'), pads = join(root, 'pads'), state = join(root, 'state'), deps = join(root, 'deps');
    const hq = join(ctx.universeRoot, 'hq.git'), store = join(ctx.universeRoot, 'store.git'), now = Date.now();
    for (const dir of [repo, pads, deps]) mkdirSync(dir, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, '.gitignore'), 'node_modules\nlog/\nout/\n'); writeFileSync(join(repo, 'old.ts'), 'old\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base'); git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const base = git(repo, 'rev-parse', 'HEAD');
    for (const bare of [hq, store]) { execFileSync('git', ['init', '-q', '--bare', bare]); git(bare, 'fetch', '-q', repo, 'main:refs/remotes/origin/main'); }

    const path = (name: string) => join(pads, name), record = (name: string) => join(root, 'records', name);
    const copy = (name: string, hours: number, more?: (at: string) => void, state = join(root, 'state')) => {
      git(repo, 'worktree', 'add', '--detach', '-q', path(name));
      writeFileSync(join(path(name), 'made.ts'), `made by ${name}\n`); git(path(name), 'add', '.'); git(path(name), 'commit', '-qm', `work of ${name}`);
      writeFileSync(join(path(name), 'half ü.ts'), `half done by ${name}\n`); rmSync(join(path(name), 'old.ts'));
      symlinkSync(deps, join(path(name), 'node_modules'), 'dir'); mkdirSync(join(path(name), 'log')); writeFileSync(join(path(name), 'log/debug-20261231.log'), 'x');
      mkdirSync(record(name), { recursive: true });
      writeFileSync(join(record(name), 'autopsy.json'), JSON.stringify({ reason: `why ${name} failed` })); writeFileSync(join(record(name), 'pre-push-tsc.jsonl'), '{}\n'); writeFileSync(join(record(name), 'uncommitted.diff'), 'in the commit already');
      more?.(path(name));
      const s = openWorkspaceStore(state); try { s.register(path(name), repo, 'fleet-batch', base); } finally { s.close(); }
      finishWorkspace(path(name), true, 72 * HOUR, state, now - hours * HOUR, join(record(name), 'autopsy.json'));
    };
    copy('whole', 25); copy('young', 23); copy('edited', 25); copy('torn', 25);
    copy('key', 73, at => writeFileSync(join(at, '.env'), 'a value'));
    copy('unrecorded', 73, () => rmSync(record('unrecorded'), { recursive: true }));
    copy('large', 73, at => writeFileSync(join(at, 'result.bin'), Buffer.alloc(2 * 1_048_576, 1)));
    copy('merging', 73, at => writeFileSync(git(at, 'rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD'), `${base}\n`));
    copy('nested', 73, at => { git(repo, 'clone', '-q', '--no-hardlinks', repo, join(at, 'inner')); });
    copy('unsaved-result', 25, at => { mkdirSync(join(at, 'out')); writeFileSync(join(at, 'out/result.json'), '{}'); });
    const names = ['whole', 'young', 'edited', 'torn', 'key', 'unrecorded', 'large', 'merging', 'nested', 'unsaved-result'], there = () => names.filter(n => existsSync(path(n)));

    const read = loadSpotCheckpointPolicy(join(policiesDir(), 'spot-checkpoint.yaml')), policy = { ...read, hq: { ...read.hq, missionCopy: { ...read.hq.missionCopy, copyMb: 1 } } };
    /** What `eln capsule ws sweep` does on a server HQ told. */
    const sweep = async () => {
      const before = process.env[FAILED_COPY_ENV]; process.env[FAILED_COPY_ENV] = String(24 * HOUR);
      try { workspaceCommand('sweep', state, { failed: await failedCopies({ stateRoot: state, policy }) }); } finally { if (before === undefined) delete process.env[FAILED_COPY_ENV]; else process.env[FAILED_COPY_ENV] = before; }
      return there();
    };
    const sshTo = (state: string): SshPort => async (_host, script) => {
      const words = /^bash -lc "eln capsule ws (.+) --json"$/u.exec(script)![1]!.split(' ');
      return { status: 0, stdout: JSON.stringify(workspaceCommand(words[0]!, state, { ids: words.slice(1) })), stderr: '', startMs: 0, endMs: 0 };
    };
    const turn = (of = state) => keptWorkTurn({ host: 'sim-spot', ssh: sshTo(of), at: new Date(now), ms: 1000, max: 50, hold: (ids, max) => holdAtHq({ repo: hq, store, ids, max }) });
    const whole = (name: string) => { const s = openWorkspaceStore(state); try { return (s.failed().find(r => r.path.endsWith(`/${name}`)) as { wholeCopy?: string }).wholeCopy!; } finally { s.close(); } };

    const index = git(path('whole'), 'ls-files', '--stage');
    assert.deepEqual(await sweep(), names, 'nothing goes before HQ has spoken');
    assert.equal(git(path('whole'), 'ls-files', '--stage'), index, 'the folder and its own index are only read');
    const made = whole('whole'), torn = whole('torn');
    // HQ has not pulled yet: it says «missing», and all stay.
    assert.deepEqual([(await turn()).missing, await sweep()], [4, names]);

    git(store, 'fetch', '-q', '--no-tags', repo, `+${policy.capsule.refPrefix}*:refs/spot-checkpoint/sim-spot/*`);   // HQ's own pull of saved work
    const blob = git(store, 'rev-parse', `${torn}:made.ts`); rmSync(join(store, 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    writeFileSync(join(path('edited'), 'late.ts'), 'after the commit was made');
    const answer = await turn();
    assert.deepEqual([answer.asked, answer.held, (answer.missing ?? 0) + (answer.broken ?? 0)], [4, 3, 1]);
    assert.deepEqual(await sweep(), names.filter(n => n !== 'whole'), 'only the copy HQ holds whole goes');
    // HQ has the commit, the uncommitted file, the deletion and the record.
    assert.equal(git(hq, 'show', `${made}:made.ts`), 'made by whole'); assert.equal(git(hq, 'show', `${made}:half ü.ts`), 'half done by whole');
    assert.match(git(hq, 'show', `${made}:${RECORD}/autopsy.json`), /why whole failed/);
    assert.deepEqual(git(hq, 'ls-tree', '--name-only', made).split('\n').includes('old.ts'), false);
    assert.deepEqual(git(hq, 'ls-tree', '--name-only', `${made}:${RECORD}`).split('\n'), ['autopsy.json', 'pre-push-tsc.jsonl']);

    // Every other one is named with its reason, in the answer HQ writes into its record; the copy of 23 hours is not due.
    const stays = Object.fromEntries(((await turn()).stays ?? []).map(x => [x.folder, x.why]));
    assert.deepEqual(Object.keys(stays).sort(), ['edited', 'key', 'large', 'merging', 'nested', 'torn', 'unrecorded', 'unsaved-result']);
    assert.match(stays['unsaved-result']!, /^removal-refused: .*retained: out\/result\.json/);
    assert.match(stays.key!, /^never leaves a server: \.env$/); assert.equal(stays.unrecorded, 'no record of the failure'); assert.match(stays.large!, /^3 MB not committed, the limit is 1$/);
    assert.equal(stays.merging, 'half done: MERGE_HEAD'); assert.match(stays.nested!, /^holds another repository: inner/); assert.equal(stays.edited, 'waits for HQ to hold it');
    // The late file is in a new commit: the next pull and the next answer let that copy go as well.
    git(store, 'fetch', '-q', '--no-tags', repo, `+${policy.capsule.refPrefix}*:refs/spot-checkpoint/sim-spot/*`);
    const late = whole('edited'); await turn();
    assert.ok(!(await sweep()).includes('edited')); assert.equal(git(hq, 'show', `${late}:late.ts`), 'after the commit was made');

    // As shipped no server is told. Named, it is a rented one where HQ answers too; a machine of our own never.
    const spot = { host: 'sim-spot', preemptible: true, paid: true, roles: ['gate' as const], tags: ['billing:spot'] }, own = { ...spot, host: 'sim-own', preemptible: false, paid: false, tags: ['billing:owned'] };
    const shipped = loadRoomPolicy(state), told = (h: typeof spot, more: object) => cleanupTold(h, { ...shipped, ...more }).some(x => x.startsWith(FAILED_COPY_ENV));
    const both = { failed_copies_host: 'sim-spot,sim-own', kept_work_host: 'sim-spot,sim-own' };
    assert.deepEqual([told(spot, {}), told(spot, both), told(spot, { failed_copies_host: '*' }), told(own, both)], [false, true, false, false]);
    // Every other rented server HQ answers is told to ask; where HQ does not answer, no copy could ever go, so nothing is told.
    const asks = (h: typeof spot, more: object) => cleanupTold(h, { ...shipped, ...more }).includes(`${FAILED_COPY_ASKS_ENV}=1`);
    assert.deepEqual([asks(spot, { kept_work_host: '*' }), asks(spot, both), asks(spot, { kept_work_host: '' }), asks(own, { kept_work_host: '*,sim-own' })], [true, false, false, false]);
    // NO-FAILED-COPY-GOES-UNASKED: a door that says nothing at all, on a server HQ has answered: after three days the copy still stays.
    workspaceCommand('sweep', state);
    assert.ok(existsSync(path('unrecorded')) && existsSync(path('torn')) && existsSync(path('young')));

    // A server that is only told to ask keeps the old times. The work goes to HQ after a day, the copy after three, and only then.
    const other = join(root, 'other'); copy('old', 73, undefined, other); copy('day', 25, undefined, other); copy('old-key', 73, at => writeFileSync(join(at, '.env'), 'a value'), other);
    const ask = async (told: boolean) => {
      const before = process.env[FAILED_COPY_ASKS_ENV]; if (told) process.env[FAILED_COPY_ASKS_ENV] = '1';
      try { workspaceCommand('sweep', other, { failed: await failedCopies({ stateRoot: other, policy }) }); } finally { if (before === undefined) delete process.env[FAILED_COPY_ASKS_ENV]; else process.env[FAILED_COPY_ASKS_ENV] = before; }
      return ['old', 'day', 'old-key'].filter(n => existsSync(path(n)));
    };
    assert.deepEqual(await ask(true), ['old', 'day', 'old-key'], 'three days are over and HQ has not spoken: it stays');
    git(store, 'fetch', '-q', '--no-tags', repo, `+${policy.capsule.refPrefix}*:refs/spot-checkpoint/sim-spot/*`);
    assert.deepEqual([(await turn(other)).held, await ask(false)], [2, ['day', 'old-key']], 'HQ holds both: the one of three days goes, also when this sweep was told nothing');
    // A machine no HQ ever answered keeps the time alone: nobody could say yes.
    const alone = join(root, 'alone'); copy('alone', 73, undefined, alone);
    workspaceCommand('sweep', alone, { failed: await failedCopies({ stateRoot: alone, policy }) });
    assert.ok(!existsSync(path('alone')));
    ctx.recorder.event('failed.copies', { went: ['whole', 'edited'], stays });
    return { ok: true };
  },
}];
