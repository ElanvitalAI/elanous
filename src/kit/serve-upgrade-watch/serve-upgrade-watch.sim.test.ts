// SERVE-UPGRADE-SELF-RESTART — literal scene (12-07 11:0x): `eln land train serve` booted 12-06 23:29 on an old install kept running
// 12 h after the rail had installed #43181 · #43641. Now the serve notices the new install at a tick boundary and exits clean for
// KeepAlive — never inside a train (a land · a push) or a smart-merge repair. No shadow mode: the watch is live in `land train serve`.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUpgradeWatch, installIdentityAt, liveInstallProbe, loadServeUpgradePolicy, parseServeUpgradePolicy, type InstallIdentity } from './index.js';
import { parseLandTrainPolicy, type Car } from '../../land-graph/train/plan.js';
import { serveQueue, type ServeDeps } from '../../land-graph/train/queue.js';
import type { TrainRunResult } from '../../land-graph/train/body.js';

const shipped = loadServeUpgradePolicy();
const trainPolicy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
const OLD: InstallIdentity = { id: '0.4.7-dev.0@d0e370a0aaaa', versionDir: '0.4.7-dev.0-d0e370a0aaaa' };
const NEW: InstallIdentity = { id: '0.4.7-dev.0@2a3247551145', versionDir: '0.4.7-dev.0-2a3247551145' };
const H = 'd86a1cd0d2b1e48bdb45964edd7acd80301ab4a5';
const result = (over: Partial<TrainRunResult>): TrainRunResult =>
  ({ status: 'done', path: [], runId: undefined, landed: [], refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [], ...over }) as TrainRunResult;

describe('policy', () => {
  test('shipped YAML parses · land-train-serve is wired · exit code restarts under KeepAlive and Restart=on-failure', () => {
    expect(shipped.enabled).toBe(true);
    expect(shipped.exitCode).not.toBe(0);
    expect(shipped.services.find((s) => s.name === 'land-train-serve')?.wired).toBe(true);
  });
  test('a bad knob fails loud', () => {
    expect(() => parseServeUpgradePolicy('check_every_sec: -1\nsettle_sec: 0\ndrain_warn_sec: 1\nexit_code: 75')).toThrow();
  });
});

describe('the watch', () => {
  const make = (installed: () => InstallIdentity | undefined, running: InstallIdentity | null = OLD) => {
    let t = 0; const rows: Record<string, unknown>[] = [];
    const w = createUpgradeWatch({ service: 'land-train-serve', probe: running ? { running, installed } : undefined, policy: shipped, ledger: (r) => rows.push(r), now: () => t });
    return { w, rows, at: (ms: number) => { t = ms; } };
  };
  test('same install → never pending, no rows', () => {
    const m = make(() => OLD);
    for (let s = 0; s < 3600; s += 15) { m.at(s * 1000); expect(m.w.pending()).toBeNull(); }
    expect(m.rows).toEqual([]);
  });
  test('a checkout (no probe) → never pending', () => {
    const m = make(() => NEW, null);
    m.at(10_000_000); expect(m.w.pending()).toBeNull();
  });
  test('new install → pending only after it stayed the same for settle_sec · one drain row', () => {
    const m = make(() => NEW);
    m.at(0); expect(m.w.pending()).toBeNull();
    m.at((shipped.checkEverySec + shipped.settleSec) * 1000);
    expect(m.w.pending()).toEqual({ from: OLD.id, to: NEW.id });
    m.at((shipped.checkEverySec * 3 + shipped.settleSec) * 1000); m.w.pending();
    expect(m.rows.filter((r) => r.event === 'serve.upgrade-drain')).toHaveLength(1);
    m.w.restart();
    expect(m.rows.at(-1)).toMatchObject({ event: 'serve.upgrade-restart', from: OLD.id, to: NEW.id, line: `upgrade-restart ${OLD.id}→${NEW.id}` });
  });
  test('current swapped back to the running install → cancel', () => {
    let cur = NEW; const m = make(() => cur);
    m.at(0); m.w.pending(); m.at(shipped.checkEverySec * 1000 * 2); expect(m.w.pending()).not.toBeNull();
    cur = OLD; m.at(shipped.checkEverySec * 1000 * 3); expect(m.w.pending()).toBeNull();
    expect(m.rows.at(-1)).toMatchObject({ event: 'serve.upgrade-cancel' });
  });
  test('current moves again during the drain → the old target is cancelled · the new one must settle first', () => {
    const THIRD: InstallIdentity = { id: '0.4.8-dev.0@43688aaaaaaa', versionDir: '0.4.8-dev.0-43688aaaaaaa' };
    let cur: InstallIdentity = NEW; const m = make(() => cur);
    const step = shipped.checkEverySec * 1000;
    m.at(0); m.w.pending(); m.at(step * 2); expect(m.w.pending()).toEqual({ from: OLD.id, to: NEW.id });
    cur = THIRD; m.at(step * 3);
    expect(m.w.pending()).toBeNull();
    expect(m.rows.at(-1)).toMatchObject({ event: 'serve.upgrade-cancel', to: NEW.id });
    m.w.restart(); expect(m.rows.some((r) => r.event === 'serve.upgrade-restart')).toBe(false);
    m.at(step * 4); expect(m.w.pending()).toEqual({ from: OLD.id, to: THIRD.id });
  });
  test('a long drain writes one slow row (never a kill)', () => {
    const m = make(() => NEW);
    m.at(0); m.w.pending(); m.at(shipped.checkEverySec * 2000); m.w.pending();
    for (let k = 1; k <= 3; k++) { m.at(shipped.checkEverySec * 2000 + shipped.drainWarnSec * 1000 * k); expect(m.w.pending()).not.toBeNull(); }
    expect(m.rows.filter((r) => r.event === 'serve.upgrade-drain-slow')).toHaveLength(1);
  });
});

describe('install identity (installer layout on disk)', () => {
  test('running = the boot version dir · installed follows the current link', () => {
    const prefix = mkdtempSync(join(tmpdir(), 'suw-'));
    const mk = (v: string, commit: string) => {
      const root = join(prefix, 'versions', v); mkdirSync(join(root, 'node_modules', 'elanous'), { recursive: true });
      writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.4.7-dev.0', commit }));
      return root;
    };
    const a = mk('0.4.7-dev.0-d0e370a0aaaa', 'd0e370a0aaaa' + '0'.repeat(28));
    const b = mk('0.4.7-dev.0-2a3247551145', '2a3247551145' + '0'.repeat(28));
    symlinkSync(join('versions', '0.4.7-dev.0-d0e370a0aaaa'), join(prefix, 'current'));
    const probe = liveInstallProbe(join(prefix, 'current', 'node_modules', 'elanous'))!;
    expect(probe.running.id).toBe('0.4.7-dev.0@d0e370a0aaaa');
    expect(probe.installed()?.id).toBe(probe.running.id);
    unlinkSync(join(prefix, 'current')); symlinkSync(join('versions', '0.4.7-dev.0-2a3247551145'), join(prefix, 'current'));
    expect(probe.running.id).toBe('0.4.7-dev.0@d0e370a0aaaa');
    expect(probe.installed()?.id).toBe('0.4.7-dev.0@2a3247551145');
    expect(installIdentityAt(a).versionDir).toBe('0.4.7-dev.0-d0e370a0aaaa');
    expect(installIdentityAt(b).commit?.startsWith('2a3247551145')).toBe(true);
  });
  test('a checkout is not an install', () => {
    expect(liveInstallProbe(join(import.meta.dir, '..', '..', '..'))).toBeUndefined();
  });
});

describe('land train serve drains at the tick boundary', () => {
  function world(o: { installedAt: (t: number) => InstallIdentity & { swappedAt?: number }; trainMs: number; lines?: number[]; repairMs?: number; parkFirst?: boolean }) {
    let lines = (o.lines ?? [43181]).map((pr) => ({ pr, note: '' }));
    let t = 0; const events: Record<string, unknown>[] = []; const landed: { pr: number; at: number }[] = [];
    let running = 0; let maxRunning = 0; let repairs = 0; let repairDone = -1;
    const car = (pr: number): Car => ({ pr, head: H, files: [`src/f${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'r' });
    const upgrade = createUpgradeWatch({ service: 'land-train-serve', probe: { running: OLD, installed: () => o.installedAt(t) }, policy: shipped, eventPrefix: 'train', ledger: (e) => events.push(e), now: () => t });
    let parkedOnce = false;
    const deps: ServeDeps = {
      queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } } as ServeDeps['queue'],
      resolve: async (prs) => ({ cars: prs.map(car), skipped: [] }),
      runTrain: async (cars) => {
        running++; maxRunning = Math.max(maxRunning, running);
        if (o.parkFirst && !parkedOnce) { parkedOnce = true; running--; return result({ sentBack: [{ pr: cars[0]!.pr, why: 'conflict with main', park: { head: H } }] }); }
        await new Promise<void>((r) => setImmediate(r)); t += o.trainMs; // a land takes minutes: the serve waits on it
        running--; for (const c of cars) landed.push({ pr: c.pr, at: t });
        return result({ landed: cars.map((c) => ({ pr: c.pr, head: H, train: 1 })) });
      },
      ...(o.repairMs !== undefined ? { repair: async () => { repairs++; await new Promise<void>((r) => setImmediate(r)); t += o.repairMs!; repairDone = t; return { outcome: 'pushed' }; } } : {}),
      ledger: (e) => { events.push(e); },
      // yield first: a wait that only moves the clock starves the train in flight, and a drain then never ends
      wait: async (ms) => { await new Promise<void>((r) => setImmediate(r)); t += ms; },
      now: () => t,
      stop: () => t > 6 * 3600_000,
      upgrade,
    };
    return { deps, events, landed, lines: () => lines, maxRunning: () => maxRunning, repairs: () => repairs, repairDone: () => repairDone, done: () => {}, now: () => t };
  }

  test('same version → serve never drains (no upgrade rows)', async () => {
    const w = world({ installedAt: () => OLD, trainMs: 60_000, lines: [43181, 43641] });
    const res = await serveQueue(w.deps, trainPolicy); w.done();
    expect(res.upgrade).toBeUndefined();
    expect(w.landed.map((l) => l.pr).sort()).toEqual([43181, 43641]);
    expect(w.events.some((e) => String(e.event).includes('upgrade'))).toBe(false);
  });

  test('version changes mid-train → the train lands first · then upgrade-restart · nothing else boards', async () => {
    const swapAt = 5 * 60_000;
    const w = world({ installedAt: (t) => (t >= swapAt ? { ...NEW, swappedAt: swapAt } : OLD), trainMs: 20 * 60_000, lines: [43181] });
    // a second car arrives after the swap: it must wait for the new process (one worker: the next pick is the next tick)
    const oneWorker = { ...trainPolicy, intake: { ...trainPolicy.intake, workers: 1 } };
    const res = await serveQueue({ ...w.deps, queue: { ...w.deps.queue, read: () => (w.now() > swapAt ? [...w.lines(), { pr: 43641, note: 'p0' }] : w.lines()) } }, oneWorker); w.done();
    expect(res.upgrade).toEqual({ from: OLD.id, to: NEW.id });
    expect(w.landed.map((l) => l.pr)).toEqual([43181]);
    const restart = w.events.find((e) => e.event === 'train.upgrade-restart')!;
    expect(restart).toMatchObject({ from: OLD.id, to: NEW.id, line: `upgrade-restart ${OLD.id}→${NEW.id}` });
    const drainAt = w.events.findIndex((e) => e.event === 'train.upgrade-drain');
    const doneAt = w.events.findIndex((e) => e.event === 'train.serve-done');
    expect(doneAt).toBeGreaterThanOrEqual(0);
    expect(w.events.findIndex((e) => e.event === 'train.upgrade-restart')).toBeGreaterThan(Math.max(drainAt, doneAt));
  });

  test('the queue file refuses the parked car → its line is kept in memory · no restart until it is written (no lost car)', async () => {
    const w = world({ installedAt: (t) => (t >= 1000 ? { ...NEW, swappedAt: 1000 } : OLD), trainMs: 0, lines: [43181], repairMs: 60_000, parkFirst: true });
    let refusals = 3; const base = w.deps.queue;
    const res = await serveQueue({ ...w.deps, queue: { ...base, requeue: (ls) => { if (ls.length && refusals-- > 0) throw new Error('flock busy'); base.requeue(ls); } } }, trainPolicy);
    expect(res.upgrade).toBeDefined();
    const refused = w.events.filter((e) => e.event === 'train.requeue-refused' || e.event === 'train.upgrade-requeue-error');
    expect(refused).toHaveLength(3);
    expect(w.events.filter((e) => e.event === 'train.upgrade-restart')).toHaveLength(1);
    expect(w.events.indexOf(refused[2]!)).toBeLessThan(w.events.findIndex((e) => e.event === 'train.upgrade-restart'));
    expect(w.lines()).toEqual([{ pr: 43181, note: 'parked: conflict with main' }]);
  });
  test('the queue file refuses a car the train sent back or a crashed run → each line is written once the file accepts', async () => {
    for (const run of ['sent-back', 'crash'] as const) {
      const w = world({ installedAt: () => OLD, trainMs: 60_000, lines: [43181] });
      let refusals = 2; let runs = 0; const base = w.deps.queue;
      const res = await serveQueue({ ...w.deps, runTrain: async (cars) => {
        if (runs++) return w.deps.runTrain(cars);
        if (run === 'crash') throw new Error('worker gone');
        return result({ sentBack: [{ pr: cars[0]!.pr, why: 'shard unmeasured' }] });
      }, queue: { ...base, requeue: (ls) => { if (ls.length && refusals-- > 0) throw new Error('flock busy'); base.requeue(ls); } } }, trainPolicy);
      expect(w.events.filter((e) => e.event === 'train.requeue-refused')).toMatchObject([{ prs: [43181] }, { prs: [43181] }]);
      expect(res.landed).toEqual([43181]); // written back, boarded again, landed
      expect(w.lines()).toEqual([]);
    }
  });
  test('a worker does not hand over while a car is only in its memory', async () => {
    const w = world({ installedAt: (t) => (t >= 1000 ? { ...NEW, swappedAt: 1000 } : OLD), trainMs: 0, lines: [43181], parkFirst: true });
    const base = w.deps.queue; const atRelease: number[][] = []; let refusals = 2;
    const upgradeSeen = () => w.events.some((e) => String(e.event).startsWith('train.upgrade'));
    await serveQueue({ ...w.deps, queue: { ...base, requeue: (ls) => { if (ls.length && (!upgradeSeen() || refusals-- > 0)) throw new Error('flock busy'); base.requeue(ls); } },
      handoff: { reserve: () => ({ files: [], prs: [] }), release: async () => { atRelease.push(w.lines().map((l) => l.pr)); return true; }, intake: () => {}, composed: () => {}, wake: new Promise(() => {}) } }, trainPolicy);
    expect(refusals).toBeLessThan(0);
    expect(atRelease).toEqual([[43181]]);
  });
  test('a repair (smart-merge push) in flight → wait for it · the parked car is already back in the queue file', async () => {
    const w = world({ installedAt: (t) => (t >= 1000 ? { ...NEW, swappedAt: 1000 } : OLD), trainMs: 0, lines: [43181], repairMs: 30 * 60_000, parkFirst: true });
    const res = await serveQueue(w.deps, trainPolicy); w.done();
    expect(res.upgrade).toBeDefined();
    expect(w.repairs()).toBe(1);
    const at = (event: string) => w.events.findIndex((e) => e.event === event);
    expect(w.repairDone()).toBeGreaterThan(0);
    expect(at('train.upgrade-restart')).toBeGreaterThan(at('train.repaired'));
    expect(w.events[at('train.upgrade-restart')]!.requeued).toEqual([]); // parking wrote the line: the restart has none to add
    expect(w.lines()).toEqual([{ pr: 43181, note: 'parked: conflict with main' }]);
  });
});

// SERVE-UPGRADE-PICK-LOOP — literal scene (12-07 13:26 live): 117 queue lines · trains finish while the next pick resolves (git ·
// gh), so inFlight never reached `workers` and the pick loop never went back to the tick top: 10+ min after the new install
// (0.4.8-dev e62f07b5) the serve had written 0 upgrade rows and kept boarding.
describe('a long queue keeps the pick loop busy — the upgrade is still noticed between picks', () => {
  test('a refused line is written back between two picks, long before the queue empties', async () => {
    const N = 40; const first = 43000;
    let lines = Array.from({ length: N }, (_, i) => ({ pr: first + i, note: '' })); let refused = false; let t = 0; let leftWhenBack = -1;
    const yieldOnce = () => new Promise<void>((r) => setImmediate(r)); let runs = 0;
    await serveQueue({
      queue: { read: () => lines.slice(0, 1), take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => {
        if (ls.length && !refused) { refused = true; throw new Error('flock busy'); }
        if (ls.some((l) => l.pr === first)) leftWhenBack = lines.length;
        lines = [...ls, ...lines];
      } },
      resolve: async (prs) => { await yieldOnce(); t += 20_000; return { cars: prs.map((pr) => ({ pr, head: H, files: [`src/p${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'r' })), skipped: [] }; },
      runTrain: async (cars) => { await yieldOnce(); t += 30_000; return runs++ ? result({ landed: cars.map((c) => ({ pr: c.pr, head: H, train: 1 })) }) : result({ sentBack: [{ pr: cars[0]!.pr, why: 'shard unmeasured' }] }); },
      ledger: () => {}, wait: async (ms) => { await yieldOnce(); t += ms; }, now: () => t, stop: () => lines.length === 0,
    } as ServeDeps, { ...trainPolicy, intake: { ...trainPolicy.intake, workers: 2 } });
    expect(refused).toBe(true);
    expect(leftWhenBack).toBeGreaterThan(N / 2);
  });
  test('40 queued cars · each train finishes during the next pick → drain + restart long before the queue empties', async () => {
    const N = 40; const swapAt = 60_000;
    let lines = Array.from({ length: N }, (_, i) => ({ pr: 43000 + i, note: '' }));
    let t = 0; const events: Record<string, unknown>[] = []; const landed: number[] = [];
    const yieldOnce = () => new Promise<void>((r) => setImmediate(r));
    const upgrade = createUpgradeWatch({ service: 'land-train-serve', policy: shipped, eventPrefix: 'train', ledger: (e) => events.push(e), now: () => t,
      probe: { running: OLD, installed: () => (t >= swapAt ? { ...NEW, swappedAt: swapAt } : OLD) } });
    const deps: ServeDeps = {
      // the window shows one line at a time: one car per pick (the live window is wide, but each pick still takes seconds)
      queue: { read: () => lines.slice(0, 1), take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } },
      resolve: async (prs) => { await yieldOnce(); t += 20_000; return { cars: prs.map((pr) => ({ pr, head: H, files: [`src/p${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'r' })), skipped: [] }; },
      runTrain: async (cars) => { await yieldOnce(); t += 30_000; landed.push(...cars.map((c) => c.pr)); return result({ landed: cars.map((c) => ({ pr: c.pr, head: H, train: 1 })) }); },
      ledger: (e) => { events.push(e); },
      // yield first: a wait that only moves the clock starves the train in flight, and a drain then never ends
      wait: async (ms) => { await new Promise<void>((r) => setImmediate(r)); t += ms; },
      now: () => t,
      stop: () => lines.length === 0,
      upgrade,
    };
    const res = await serveQueue(deps, { ...trainPolicy, intake: { ...trainPolicy.intake, workers: 2 } });
    expect(res.upgrade).toEqual({ from: OLD.id, to: NEW.id });
    expect(events.filter((e) => e.event === 'train.upgrade-restart')).toHaveLength(1);
    expect(landed.length).toBeLessThan(10);
    expect(lines.length).toBeGreaterThan(N - 10);
  });
});
