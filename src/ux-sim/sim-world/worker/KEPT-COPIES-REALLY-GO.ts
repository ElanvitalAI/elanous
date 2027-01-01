// KEPT-COPIES-REALLY-GO · test universe: the real collector, the real ledger and real git worktrees; only the free space is told.
// S: a body that fails leaves its work apart and its copy for a look, 72 hours. C: every copy has a linked `node_modules` and a `log/`, git calls both
// «ignored», and the collector kept each folder with an ignored file. On 12-29 two spots held 44 GB of copies and took no work. Q: does a copy go when its
// time is over, and does nothing go that is not saved? A: a link, a build and our own debug logs are no work; anything else keeps the copy, by name, also a log that a body wrote as its result.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Database } from 'bun:sqlite';
import { cleanupTold, workspaceCleanup } from '../../../kit/host-readiness/live.js';
import { sweepWorkspaceGc, workspaceGcPolicy } from '../../../worker/capsule-workspace-gc.js';
import { finishWorkspace, openWorkspaceStore, workspaceSalvageId } from '../../../worker/capsule-workspace-store.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KEPT-COPIES-REALLY-GO', title: 'The copy of a failed body goes when its time is over, and its work stays',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spot'), repo = join(root, 'repo'), pads = join(root, 'pads'), state = join(root, 'state'), deps = join(root, 'deps');
    for (const dir of [repo, pads, deps]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(deps, 'installed.js'), 'shared');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, '.gitignore'), 'node_modules\nlog/\n.elanous/\n*.log\n.env\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD'), now = Date.now(), ended = now - 30 * HOUR;
    /** What every capsule holds at its end: a commit, a change, the linked packages and its debug logs. */
    const copy = (name: string, at: number, more?: (path: string) => void) => {
      const path = join(pads, name);
      git(repo, 'worktree', 'add', '--detach', '-q', path);
      writeFileSync(join(path, 'made.ts'), `made by ${name}`); git(path, 'add', '.'); git(path, 'commit', '-qm', `work of ${name}`);
      writeFileSync(join(path, 'half.ts'), `half done by ${name}`);
      symlinkSync(deps, join(path, 'node_modules'), 'dir');
      for (const dir of ['log', '.elanous/debug']) mkdirSync(join(path, dir), { recursive: true });
      for (const log of ['log/debug-20261229.log', 'log/debug-20261229.1.log', 'log/retention-83263.log', '.elanous/debug/chat-20261229.log']) writeFileSync(join(path, log), 'x');
      more?.(path);
      const store = openWorkspaceStore(state); try { store.register(path, repo, 'fleet-batch', base); } finally { store.close(); }
      finishWorkspace(path, true, 72 * HOUR, state, at, join(root, `${name}.json`));
      return path;
    };
    const over = copy('over', now - 73 * HOUR), day = copy('day', ended), fresh = copy('fresh', now - 2 * HOUR), key = copy('key', now - 73 * HOUR, path => writeFileSync(join(path, '.env'), 'a key')),
      big = copy('big', now - 73 * HOUR, path => writeFileSync(join(path, 'data.txt'), 'a line of a large result\n'.repeat(120_000)));
    const results = ['results.log', 'log/results.log', 'log/debug-run/debug-1.log'].map((file, i) => ({ file, path: copy(`result-${i}`, now - 73 * HOUR, path => { mkdirSync(dirname(join(path, file)), { recursive: true }); writeFileSync(join(path, file), 'what the body found'); }) }));
    const asked = new Set<string>(), sweep = (short: boolean) => {
      const store = openWorkspaceStore(state);
      try { return sweepWorkspaceGc(store.port, { ...workspaceGcPolicy(state), yellow: 0, red: 0, shortAutopsy: DAY, short: path => { asked.add(path); return short; } }, now); } finally { store.close(); }
    };
    const saved = (path: string) => { const dir = join(state, 'capsule-ws', 'salvage', workspaceSalvageId(path)); return readdirSync(dir).map(name => readFileSync(join(dir, name), 'utf8')).join('\n'); };

    // Room enough: 72 hours hold, and the copy whose time is over goes.
    sweep(false);
    assert.deepEqual([over, day, fresh, key].map(existsSync), [false, true, true, true]);
    assert.ok(saved(over).includes('made by over') && saved(over).includes('half done by over'));
    // Work of about 3 MB is saved and goes as well: git's long answer was refused before, at every sweep.
    assert.equal(existsSync(big), false); assert.ok(saved(big).length > 2_500_000);
    // A reason written while the owner ran must not survive its end.
    { const store = openWorkspaceStore(state); try { store.port.put({ ...store.port.rows().find(r => r.path === fresh)!, keepReason: 'owner-running' }); } finally { store.close(); } }
    // A spot short of room: a day is enough. The one of two hours ago stays.
    sweep(true);
    assert.deepEqual([day, fresh, key].map(existsSync), [false, true, true]);
    assert.ok(saved(day).includes('made by day') && saved(day).includes('half done by day'));
    // The linked packages belong to every body: only the link went.
    assert.equal(readFileSync(join(deps, 'installed.js'), 'utf8'), 'shared');
    // A file nobody saved keeps its copy, and the record names it.
    const db = new Database(join(state, 'capsule-ws', 'ledger.sqlite'), { readonly: true });
    const whyOf = (path: string) => (db.query("SELECT reason FROM events WHERE path=? AND kind='refusal' ORDER BY at DESC LIMIT 1").get(path) as { reason: string } | null)?.reason ?? 'no refusal';
    const why = whyOf(key), kept = results.map(r => [existsSync(join(r.path, r.file)), whyOf(r.path).endsWith(`retained: ${r.file}`)]); db.close();
    assert.match(why, /Ignored files in workspace; retained: \.env/);
    assert.deepEqual(kept, results.map(() => [true, true]));
    // Every folder that stays says why in its own row.
    const rows = new Database(join(state, 'capsule-ws', 'ledger.sqlite'), { readonly: true }), stays = (path: string) => (JSON.parse((rows.query('SELECT value FROM rows WHERE path=?').get(path) as { value: string }).value) as { keepReason?: string }).keepReason ?? 'nothing';
    const reasons = [fresh, key].map(stays); rows.close();
    assert.equal(reasons[0], 'failed-copy-to-look-at'); assert.match(reasons[1]!, /^removal-refused: .*retained: \.env/);
    // The room is asked of the disk the copies lie on.
    assert.deepEqual([...asked].map(path => basename(path)).filter(name => name === 'day' || name === 'fresh').sort(), ['day', 'fresh']); assert.ok([...asked].every(path => basename(dirname(path)) === 'pads'));

    // HQ tells a spot its line, and no other server.
    const told = (tags: string[]) => workspaceCleanup(60, cleanupTold({ preemptible: false, tags }));
    assert.match(told(['billing:spot']), /60 env ELANOUS_SPOT_ROOM_GB=\d+ ELANOUS_SPOT_AUTOPSY_MS=\d+ eln capsule ws sweep/);
    assert.ok(!told(['billing:owned']).includes('ELANOUS_SPOT') && told(['billing:owned']).includes('60 eln capsule ws sweep'));
    ctx.recorder.event('kept.copies', { went: ['over', 'day'], stayed: ['fresh', 'key'], why });
    return { ok: true };
  },
}];
