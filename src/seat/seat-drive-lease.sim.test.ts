// SEAT-TUI-SINGLETON-PASSIVE — sim edge scenes (12-06 incident: a bare `elanous` in seats/OP drove OP next to the real eln OP).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acquireSeatDrive, beatSeatDrive, startSeatDriveBeat, readSeatDrivePolicy, releaseSeatDrive, seatDriveLeasePath, SEAT_PASSIVE_ENV,
  type SeatDriveDeps, type SeatDriver,
} from './seat-drive-lease.js';
import { resolveSeatIdentity } from './seat-identity.js';
import { bootSeatDrive, runSeatSlash, startOwnerBeat } from '../tui/seat-drive-wire.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const policy = { beatMs: 15_000, liveMs: 90_000, lockStaleMs: 10_000, lockWaitMs: 200 };

function world() {
  const root = mkdtempSync(join(tmpdir(), 'seat-drive-')); roots.push(root);
  let clock = Date.parse('2026-12-06T04:19:00Z');
  const alive = new Set<number>();
  const deps: SeatDriveDeps = { root, policy, now: () => clock, processAlive: (pid) => alive.has(pid), sleep: () => { clock += 20; } };
  return { root, deps, alive, tick: (ms: number) => { clock += ms; } };
}
const tui = (pid: number, nonce: string | null, extra: Partial<SeatDriver> = {}): SeatDriver =>
  ({ pid, start: `s${pid}`, host: 'mshq', nonce, ppid: 1, workspace: 'OP', ...extra });

describe('seat drive lease — sim scenes', () => {
  test('policy file is read and clamped', () => {
    const p = readSeatDrivePolicy();
    expect(p.beatMs).toBeGreaterThan(0);
    expect(p.liveMs).toBeGreaterThanOrEqual(p.beatMs * 2);
  });

  test('scene 1 · second start while the first is alive → passive (the 12-06 11:22 duplicate)', () => {
    const w = world();
    const real = tui(86750, 'pfa69b181'); const dup = tui(64522, 'p4c374258');
    w.alive.add(real.pid).add(dup.pid);
    expect(acquireSeatDrive('OP', real, w.deps)).toMatchObject({ mode: 'owner', took: 'fresh' });
    w.tick(30_000);
    const second = acquireSeatDrive('OP', dup, w.deps);
    expect(second).toMatchObject({ mode: 'passive', reason: 'live-holder', holder: { pid: 86750, nonce: 'pfa69b181' } });
    // the lease still names the real driver
    expect(JSON.parse(readFileSync(seatDriveLeasePath(w.root, 'OP'), 'utf8')).pid).toBe(86750);
  });

  test('scene 2 · the first dies → a takeover by command makes the second the owner', () => {
    const w = world();
    const real = tui(86750, 'pfa69b181'); const dup = tui(64522, 'p4c374258');
    w.alive.add(real.pid).add(dup.pid);
    acquireSeatDrive('OP', real, w.deps);
    expect(acquireSeatDrive('OP', dup, w.deps).mode).toBe('passive');
    w.alive.delete(real.pid);
    const taken = acquireSeatDrive('OP', dup, w.deps);
    expect(taken).toMatchObject({ mode: 'owner', took: 'stale', previous: { pid: 86750 } });
    // the dead owner's next beat (if it ever wakes) learns it lost
    expect(beatSeatDrive('OP', real, w.deps)).toMatchObject({ kind: 'lost', holder: { pid: 64522 } });
  });

  test('scene 2b · a hung owner (pid alive, beat older than live_seconds) is stale too', () => {
    const w = world();
    const real = tui(1, 'pa'); const dup = tui(2, 'pb');
    w.alive.add(1).add(2);
    acquireSeatDrive('OP', real, w.deps);
    w.tick(policy.liveMs + 1);
    expect(acquireSeatDrive('OP', dup, w.deps)).toMatchObject({ mode: 'owner', took: 'stale' });
  });

  test('scene 2c · force takeover from a live holder; the old owner beat sees «lost»', () => {
    const w = world();
    const real = tui(1, 'pa'); const dup = tui(2, 'pb');
    w.alive.add(1).add(2);
    acquireSeatDrive('OP', real, w.deps);
    expect(acquireSeatDrive('OP', dup, w.deps, { force: true })).toMatchObject({ mode: 'owner', took: 'forced' });
    expect(beatSeatDrive('OP', real, w.deps).kind).toBe('lost');
    expect(beatSeatDrive('OP', dup, w.deps).kind).toBe('kept');
    // the old owner reboots: it now comes back passive
    expect(acquireSeatDrive('OP', real, w.deps)).toMatchObject({ mode: 'passive', holder: { pid: 2 } });
  });

  test('scene 3 · two start simultaneously → exactly one owner', async () => {
    const w = world();
    const n = 8;
    for (let i = 1; i <= n; i += 1) w.alive.add(1000 + i);
    // real processes racing the same lock directory: spawn bun children so mkdir contention is real
    const script = join(w.root, 'race.ts');
    writeFileSync(script, `import { acquireSeatDrive } from ${JSON.stringify(join(import.meta.dir, 'seat-drive-lease.ts'))};
const pid = Number(process.argv[2]);
const d = acquireSeatDrive('OP', { pid, start: 's', host: 'mshq', nonce: 'p' + pid }, { root: ${JSON.stringify(w.root)},
  policy: { beatMs: 15000, liveMs: 90000, lockStaleMs: 10000, lockWaitMs: 5000 }, processAlive: () => true });
console.log(d.mode);`);
    const procs = Array.from({ length: n }, (_, i) => Bun.spawn([process.execPath, script, String(1001 + i)], { stdout: 'pipe', stderr: 'pipe' }));
    const modes = await Promise.all(procs.map(async (p) => (await new Response(p.stdout).text()).trim()));
    expect(modes.filter((m) => m === 'owner')).toHaveLength(1);
    expect(modes.filter((m) => m === 'passive')).toHaveLength(n - 1);
  });

  test('scene 4 · els relaunch of the same pane (same nonce) is not a duplicate', () => {
    const w = world();
    const before = tui(100, 'pfa69b181'); const after = tui(200, 'pfa69b181');
    w.alive.add(100).add(200); // the old process has not finished exiting yet
    acquireSeatDrive('OP', before, w.deps);
    expect(acquireSeatDrive('OP', after, w.deps)).toMatchObject({ mode: 'owner', took: 'successor' });
  });

  test('scene 4b · execve self-restart (same pid) keeps the seat; a waiting-parent restart child succeeds it', () => {
    const w = world();
    const me = tui(300, null); w.alive.add(300);
    acquireSeatDrive('OP', me, w.deps);
    expect(acquireSeatDrive('OP', me, w.deps)).toMatchObject({ mode: 'owner', took: 'self' });
    const child = tui(301, null, { ppid: 300, restarted: true }); w.alive.add(301);
    expect(acquireSeatDrive('OP', child, w.deps)).toMatchObject({ mode: 'owner', took: 'successor' });
  });

  test('scene 4c · a nested eln the owner spawned (inherits the pane, no restart) is passive', () => {
    const w = world();
    const owner = tui(400, 'pfa69b181'); w.alive.add(400);
    acquireSeatDrive('OP', owner, w.deps);
    const nested = tui(401, 'pfa69b181', { ppid: 400, nested: true }); w.alive.add(401);
    expect(acquireSeatDrive('OP', nested, w.deps).mode).toBe('passive');
    const spawned = tui(402, null, { ppid: 400 }); w.alive.add(402);
    expect(acquireSeatDrive('OP', spawned, w.deps).mode).toBe('passive');
  });

  test('mixed builds · an older driver with only an inbox.alive beat keeps a new TUI passive; a dead one does not', () => {
    const w = world();
    mkdirSync(join(w.root, 'OP'), { recursive: true });
    writeFileSync(join(w.root, 'OP', 'inbox.alive'), JSON.stringify({ pid: 86750, host: 'mshq', sessionId: 's', startedAt: '2026-12-06T04:00:00Z', beatAt: '2026-12-06T04:18:45Z' }));
    w.alive.add(86750).add(7);
    expect(acquireSeatDrive('OP', tui(7, 'p7'), w.deps)).toMatchObject({ mode: 'passive', holder: { pid: 86750 } });
    // the old driver itself (same pid, now on the new build after execve) takes the lease
    expect(acquireSeatDrive('OP', tui(86750, 'pfa69b181'), w.deps)).toMatchObject({ mode: 'owner', took: 'self' });
    const w2 = world();
    mkdirSync(join(w2.root, 'OP'), { recursive: true });
    writeFileSync(join(w2.root, 'OP', 'inbox.alive'), JSON.stringify({ pid: 999, host: 'mshq', sessionId: 's', startedAt: '2026-12-06T04:00:00Z', beatAt: '2026-12-06T04:18:45Z' }));
    w2.alive.add(8);
    expect(acquireSeatDrive('OP', tui(8, 'p8'), w2.deps)).toMatchObject({ mode: 'owner', took: 'stale' });
  });

  test('review must-fix · an older-build driver (inbox.alive only) is never force-taken — it could not see the takeover', () => {
    const w = world();
    mkdirSync(join(w.root, 'OP'), { recursive: true });
    writeFileSync(join(w.root, 'OP', 'inbox.alive'), JSON.stringify({ pid: 86750, host: 'mshq', sessionId: 's', startedAt: '2026-12-06T04:00:00Z', beatAt: '2026-12-06T04:18:45Z' }));
    w.alive.add(86750).add(7);
    expect(acquireSeatDrive('OP', tui(7, 'p7'), w.deps, { force: true })).toMatchObject({ mode: 'passive', reason: 'old-build-holder' });
  });

  test('review must-fix · an owner whose beats cannot confirm the lease stops driving before others may call it stale', async () => {
    const w = world();
    const me = tui(1, 'pa'); w.alive.add(1);
    acquireSeatDrive('OP', me, w.deps);
    // hold the lock forever (a wedged peer): every beat is «unconfirmed»
    const path = seatDriveLeasePath(w.root, 'OP');
    mkdirSync(`${path}.lock`);
    let clock = Date.now();
    const lost: unknown[] = [];
    const beat = startSeatDriveBeat('OP', me, (h) => { lost.push(h); }, { root: w.root, now: () => clock, processAlive: () => true, sleep: () => {},
      policy: { beatMs: 5, liveMs: 30, lockStaleMs: 60_000, lockWaitMs: 0 } });
    for (let i = 0; i < 20 && lost.length === 0; i += 1) { clock += 10; await Bun.sleep(8); }
    beat.stop();
    expect(lost).toEqual([null]);
  });

  test('review must-fix · a holder swept off a stale lock never removes the next owner\'s lock nor writes the lease', () => {
    const w = world();
    const path = seatDriveLeasePath(w.root, 'OP');
    w.alive.add(1).add(2);
    // holder 1 «pauses» inside its critical section: simulate by sweeping the lock and installing another owner's lock
    let swept = false;
    const sneaky: SeatDriveDeps = { ...w.deps, processAlive: (pid) => {
      if (!swept) {
        swept = true;
        rmSync(`${path}.lock`, { recursive: true, force: true });
        mkdirSync(`${path}.lock`); writeFileSync(join(`${path}.lock`, 'owner'), 'someone-else');
      }
      return w.alive.has(pid);
    } };
    acquireSeatDrive('OP', tui(2, 'pb'), w.deps); // a live holder so the acquire reaches processAlive
    const out = acquireSeatDrive('OP', tui(1, 'pa'), sneaky, { force: true });
    expect(out).toMatchObject({ mode: 'passive', reason: 'lock-busy' });
    expect(readFileSync(join(`${path}.lock`, 'owner'), 'utf8')).toBe('someone-else'); // the new owner's lock survives
    expect(JSON.parse(readFileSync(path, 'utf8')).pid).toBe(2); // and the lease was not overwritten
  });

  test('review must-fix · an older-build driver with an old beat but a live process is still the driver', () => {
    const w = world();
    mkdirSync(join(w.root, 'OP'), { recursive: true });
    writeFileSync(join(w.root, 'OP', 'inbox.alive'), JSON.stringify({ pid: 86750, host: 'mshq', sessionId: 's', startedAt: '2026-12-06T00:00:00Z', beatAt: '2026-12-06T01:00:00Z' }));
    w.alive.add(86750).add(7);
    expect(acquireSeatDrive('OP', tui(7, 'p7'), w.deps)).toMatchObject({ mode: 'passive', reason: 'old-build-holder' });
  });

  test('a crashed acquirer\'s lock directory is broken after lock_stale_seconds; a live lock keeps the boot passive', () => {
    const w = world();
    const path = seatDriveLeasePath(w.root, 'OP');
    mkdirSync(`${path}.lock`, { recursive: true });
    const old = (Date.parse('2026-12-06T04:19:00Z') - 60_000) / 1000;
    utimesSync(`${path}.lock`, old, old);
    w.alive.add(5);
    expect(acquireSeatDrive('OP', tui(5, 'p5'), w.deps).mode).toBe('owner');
    const fresh = Date.parse('2026-12-06T04:19:00Z') / 1000 + 10;
    mkdirSync(`${path}.lock`);
    utimesSync(`${path}.lock`, fresh, fresh);
    w.alive.add(6);
    expect(acquireSeatDrive('OP', tui(6, 'p6'), w.deps)).toMatchObject({ mode: 'passive', reason: 'lock-busy' });
  });

  test('release removes only our own lease', () => {
    const w = world();
    w.alive.add(1).add(2);
    acquireSeatDrive('OP', tui(1, 'pa'), w.deps);
    expect(releaseSeatDrive('OP', tui(2, 'pb'), w.deps)).toBe(false);
    expect(releaseSeatDrive('OP', tui(1, 'pa'), w.deps)).toBe(true);
    expect(acquireSeatDrive('OP', tui(2, 'pb'), w.deps)).toMatchObject({ mode: 'owner', took: 'fresh' });
  });
});

describe('seat drive wire — TUI boot', () => {
  test('passive boot marks the env and the seat identity door answers «not a seat»; takeover by command', () => {
    const w = world();
    w.alive.add(86750);
    acquireSeatDrive('OP', tui(86750, 'pfa69b181'), w.deps);
    const env: NodeJS.ProcessEnv = { ELANOUS_TRACK: 'OP', ELANOUS_ELS_PANE: 'p4c374258' };
    const logs: string[] = [];
    const boot = bootSeatDrive((e) => { logs.push(e); }, { ...w.deps, processAlive: (pid) => pid === 86750 || pid === process.pid, cwd: '/Users/x/elanous-hq/seats/OP', env });
    expect(boot).toMatchObject({ seat: 'OP', passive: true });
    expect(boot.banner).toContain('Seat OP is already driven by els pane pfa69b181');
    expect(boot.banner).toContain('passive');
    expect(env[SEAT_PASSIVE_ENV]).toBe('OP');
    expect(logs).toEqual(['passive']);
    expect(resolveSeatIdentity({ cwd: '/Users/x/elanous-hq/seats/OP', env })).toBeNull();
    // judging this process from outside (env: {}) still sees the folder seat
    expect(resolveSeatIdentity({ cwd: '/Users/x/elanous-hq/seats/OP', env: {} })?.seat).toBe('OP');
    // a passive owner beat is a no-op
    const beat = startOwnerBeat(boot, { log: () => {}, notice: () => {}, restart: () => {}, quit: () => {} }, w.deps);
    beat.stop();
    // takeover refused while the owner lives, accepted with force
    const refused = runSeatSlash(boot, ['takeover'], { ...w.deps, processAlive: (pid) => pid === 86750 || pid === process.pid });
    expect(refused.restart).toBe(false);
    expect(refused.lines[0]).toContain('still driven by els pane pfa69b181');
    const forced = runSeatSlash(boot, ['takeover', 'force'], { ...w.deps, processAlive: (pid) => pid === 86750 || pid === process.pid });
    expect(forced).toMatchObject({ restart: true });
    // the reboot (same pid · execve) comes back owner and clears the inherited marker
    const again = bootSeatDrive(() => {}, { ...w.deps, processAlive: () => true, cwd: '/Users/x/elanous-hq/seats/OP', env });
    expect(again).toMatchObject({ passive: false, decision: { mode: 'owner', took: 'self' } });
    expect(env[SEAT_PASSIVE_ENV]).toBeUndefined();
  });

  test('review must-fix · no lease decision (policy unreadable) + a live inbox beat of another driver → passive', () => {
    const w = world();
    mkdirSync(join(w.root, 'OP'), { recursive: true });
    writeFileSync(join(w.root, 'OP', 'inbox.alive'), JSON.stringify({ pid: 86750, host: require('node:os').hostname(), sessionId: 's',
      startedAt: new Date(Date.now() - 60_000).toISOString(), beatAt: new Date(Date.now() - 5_000).toISOString() }));
    const env: NodeJS.ProcessEnv = { ELANOUS_ELS_PANE: 'pz' };
    const broken = { root: w.root, now: Date.now, processAlive: (pid: number) => pid === 86750, cwd: '/Users/x/elanous-hq/seats/OP', env,
      get policy(): never { throw new Error('policy unreadable'); } };
    const boot = bootSeatDrive(() => {}, broken as never);
    expect(boot).toMatchObject({ passive: true, decision: { mode: 'passive', reason: 'decide-failed', holder: { pid: 86750 } } });
    expect(env[SEAT_PASSIVE_ENV]).toBe('OP');
  });

  test('review must-fix · no lease decision + a live lease holder (no inbox beat) → passive', () => {
    const w = world();
    const holder = { pid: 4242, start: null, host: require('node:os').hostname(), nonce: 'pq' };
    w.alive.add(4242);
    acquireSeatDrive('OP', holder, w.deps);
    const env: NodeJS.ProcessEnv = { ELANOUS_ELS_PANE: 'pz' };
    const broken = { root: w.root, now: Date.now, processAlive: (pid: number) => pid === 4242, cwd: '/Users/x/elanous-hq/seats/OP', env,
      get policy(): never { throw new Error('policy unreadable'); } };
    expect(bootSeatDrive(() => {}, broken as never)).toMatchObject({ passive: true, decision: { reason: 'decide-failed', holder: { pid: 4242 } } });
  });

  test('a non-seat TUI takes no lease', () => {
    const w = world();
    const boot = bootSeatDrive(() => {}, { ...w.deps, cwd: '/tmp/somewhere', env: {} });
    expect(boot).toMatchObject({ seat: null, passive: false, decision: null });
  });
});
