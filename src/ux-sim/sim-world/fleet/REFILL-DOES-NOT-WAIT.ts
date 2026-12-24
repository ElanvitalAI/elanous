// REFILL-DOES-NOT-WAIT — the conductor takes the recent copy of the open pull requests while another program refreshes it. It used to wait 20 seconds
// for a refresh that takes 38, and then took the same copy. An older copy is still refreshed by whoever finds nobody at it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, runPendingLaunches, type ConductorDeps, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { liveGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { readOpenPrSnapshot, snapshotPath, type SnapshotDeps } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { rateWindowPath } from '../../../kit/gh-governor/rate-window.js';
import type { SimWorldScenario } from '../types.js';
import { goal } from './fleet-place-in-two-minutes.js';
import { makeWorld } from './FLEET-LAUNCH-OUTSIDE-THE-TURN.js';
import { world } from './repair-goals-go-to-subagents.js';

const REPO = resolve(import.meta.dir, '../../../..'), NODES = join(REPO, 'src/kit/fleet-conductor/graph-nodes.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REFILL-DOES-NOT-WAIT',
  title: 'The refill takes the recent list of pull requests at once while it is being refreshed, and does not sit out slow starts',
  async run(ctx) {
    const { refill } = loadFleetConductorPolicy(), policy = liveGhGovernorPolicy()!, max = refill.openPrsMaxAgeSec, { staleMaxSec, ttlSec, waitForRefresherSec } = policy.snapshot;
    assert.ok(ttlSec < max && max < staleMaxSec && refill.launchWaitSec < waitForRefresherSec, 'the numbers of the two policies fit together');
    const put = (root: string, ageSec: number, pr: number, now: number) => {
      const path = snapshotPath(root, { slug: null, cwd: REPO }); mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ v: 1, slug: null, fetchedAt: now - ageSec * 1000, prs: [{ number: pr, title: `part ${pr}`, headRefOid: 'a'.repeat(40) }], by: 1 }));
      return path;
    };
    // C1 the conductor's own door, in a process of its own: another program holds the refresh, the copy is older than the file's own minute.
    const live = join(ctx.universeRoot, 'live'), file = put(live, ttlSec + 30, 7, Date.now()); writeFileSync(`${file}.lock`, `${process.pid} ${Date.now()}`);
    const door = () => {
      writeFileSync(rateWindowPath(live), JSON.stringify({ at: Date.now(), core: null, graphql: null, core2TriedAt: Date.now(), core2Routes: [] }));   // read just now, so GitHub is not asked for it
      const r = spawnSync(process.execPath, ['-e', `const m = await import(${JSON.stringify(NODES)}); const root = ${JSON.stringify(live)}; const { ports } = m.liveDeps({ input: { vars: { stateRoot: root, seatState: root } } }); const s = Date.now(), l = ports.openPrs(); process.stdout.write('GOT ' + JSON.stringify({ prs: l.map(p => p.number), ms: Date.now() - s })); process.exit(0);`],
        { cwd: REPO, encoding: 'utf8', timeout: 90_000, env: { ...process.env, ELANOUS_STATE_DIR: live, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
      const got = JSON.parse(/GOT (.*)$/u.exec(r.stdout)?.[1] ?? '{}') as { prs?: number[]; ms?: number }; ctx.recorder.event('door', { ...got, err: r.stderr.slice(-300) }); return got;
    };
    const first = door(); assert.deepEqual(first.prs, [7]); assert.ok(first.ms! < waitForRefresherSec * 500, `it waited ${first.ms} ms`);
    // C2 a landing has just dropped the file: its last copy is the answer.
    renameSync(file, `${file}.dropped`); const second = door(); assert.deepEqual(second.prs, [7]); assert.ok(second.ms! < waitForRefresherSec * 500, `it waited ${second.ms} ms`);
    // E1 an older copy: refreshed when nobody is at it, taken as it is while somebody is, and past the longest age it is no answer.
    let now = Date.now(), asked = 0; const root = join(ctx.universeRoot, 'reader'), t = { slug: null, cwd: REPO };
    const deps: SnapshotDeps = { stateRoot: root, policy, now: () => now, sleep: ms => { now += ms; }, alive: () => true, copyMaxAgeSec: max, git: () => ({ ok: false, stdout: '' }) as never, run: () => { asked++; return { ok: false, exitCode: 1, stdout: '', stderr: 'slow' }; } };
    const path = put(root, max + 5, 8, now), read = (): number[] | string => { try { return readOpenPrSnapshot(t, deps).prs.map(p => p.number!); } catch { return 'no list'; } };
    read(); assert.ok(asked > 0, 'an old copy with nobody refreshing it is refreshed');
    rmSync(`${path}.failed`, { force: true }); writeFileSync(`${path}.lock`, `42 ${now}`); asked = 0; let from = now;
    assert.deepEqual([read(), asked, now - from], [[8], 0, 0]);
    put(root, staleMaxSec + 1, 9, now); writeFileSync(`${path}.lock`, `42 ${now}`); from = now;
    assert.equal(read(), 'no list');
    // E2 a reader that did not ask for the copy waits for the refresh as before.
    put(root, max - 5, 10, now); writeFileSync(`${path}.lock`, `42 ${now}`); from = now;
    readOpenPrSnapshot(t, { ...deps, copyMaxAgeSec: undefined }); assert.ok(now - from >= waitForRefresherSec * 1000);
    // C3 the plan comes from the list, the start from a new read: the same pull request starts its repair once, and not when it landed, moved or
    // could not be read meanwhile. That is nobody's failure: the host is not marked, and the goal is ready again.
    type View = ReturnType<ConductorDeps['ports']['prView']>;
    const start = async (name: string, now: (v: NonNullable<View>) => View) => {
      const w = await world(join(ctx.universeRoot, name), { 42: { branch: 'fleet/part-42' } }), base = w.d(), seen = base.ports.prView(42);
      const d: ConductorDeps = { ...base, listedPr: () => seen, ports: { ...base.ports, prView: () => now(seen!) } };
      const jobs = nodePlace({ ...d, deferLaunch: true }).queuedLaunches as LaunchJob[]; assert.equal(jobs.length, 1, 'planned from the list');
      await runPendingLaunches(d, jobs);
      const g = w.row(); ctx.recorder.event('start', { name, launched: w.launches.length, status: g.status, tried: g.triedHosts, log: w.log().slice(-400) });
      return [w.launches.length, g.status, g.triedHosts.length, g.attempts];
    };
    assert.deepEqual(await start('same', v => v), [1, 'placed', 0, 0]);
    assert.deepEqual(await start('landed', v => ({ ...v, state: 'MERGED' })), [0, 'verified', 0, 0]);
    assert.deepEqual(await start('moved', v => ({ ...v, head: 'b'.repeat(40) })), [0, 'verified', 0, 0]);
    assert.deepEqual(await start('unread', () => null), [0, 'verified', 0, 0]);
    // C4 one server with one seat, and a start that takes longer than the pass waits: its seat is taken and its goal is out for every later pass.
    const w = makeWorld(ctx.universeRoot, 'one-seat', ['h1'], { goals: { G1: goal('G1', 'verified') as never, G2: goal('G2', 'verified') as never }, batches: {}, pregates: {} });
    const pass = (run: string) => { const d = w.deps(run); return nodeRefill({ ...d, policy: { ...d.policy, refill: { ...d.policy.refill, launchWaitSec: 0.05 } } }, []); };
    for (const run of ['refill-1', 'refill-2', 'refill-3']) await pass(run);
    assert.deepEqual(w.launched.map(x => x.goals), [['G1']], 'one start: not the same goal twice, and nothing beside it');
    w.resolveAll(5_000);
    for (let i = 0; i < 100 && Object.values(readLedger(w.deps()).batches).some(b => b.launching); i++) await new Promise(r => setTimeout(r, 20));
    await pass('refill-4');
    assert.deepEqual(Object.values(readLedger(w.deps()).batches).map(b => [b.goals, b.state]), [[['G1'], 'placed']]);
    return { ok: true };
  },
}];
