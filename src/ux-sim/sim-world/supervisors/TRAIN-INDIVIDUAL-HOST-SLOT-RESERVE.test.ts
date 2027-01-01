import { deadlineTrial } from './train-slot-deadline-device.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KNOB } from '../../../kit/resource-facts/cap-knobs.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { cachedSlotProbe, createTscSlotReserve, loadLandChecksPolicy, reserveKindOf, runRemoteCheck, SLOT_PROBE, withSlotWait, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import { individualLane } from '../../../land-graph/train/individual.js';
import { LIVE_SLOT_PROBE_CMD, liveSlotProbe, loadLandTrainPolicyFile, runShard, sh, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';

const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
// These scenes model two 9 GB checks on a 48 GB gate-only host, independently
// of the live fleet's changing per-check memory allowance.
const slots: NonNullable<ReturnType<typeof loadLandChecksPolicy>['slots']> = {
  memReserveGb: 32, memReserveGateSpotGb: 24, boxGb: 24,
  ratchetPerHost: 1, ratchetInstallSec: 300,
  memGb: { gates: 4, ratchet: 9, tsc: 9, isolation: 3 },
  waitSec: 120, pollSec: 15, probeCacheSec: 60,
};
const scenePolicy = { ...loadLandChecksPolicy(), slots };
const kb = (gb: number) => Math.round(gb * 1048576);
const probeStdout = (totalGb: number, availGb: number, tscN = 0, isoN = 0) =>
  `${kb(totalGb)}\n${kb(availGb)}\n${tscN}\n${isoN}\n`;

function spotHost(index: number, memGb = 48, memAvailGb = 44): HostFact {
  const readiness = { at: new Date().toISOString(), verdict: 'ready' as const, failed: [], repoLagH: 0,
    passed: ['repo_fresh', 'data_disk', 'base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'pty_spawn', 'relay_status', 'gate_mirror', 'gate_role', 'gate_runtime', 'eln_version', 'root_disk', 'unheld', 'tailnet_name'] };
  return {
    host: `spot-${index}`, roles: ['gate'], preemptible: true, paid: false, paidApproved: true,
    hq: false, health: 'healthy', priority: index, ncpu: 8, load1: index, loadAt: new Date().toISOString(),
    memAvailGb, diskFreeMb: 65536, readiness, capability: healMeasurements(readiness, null), note: null,
    source: 'ledger', guardian: { capacity: { memGb } },
  };
}

const evidence = () => [spotHost(100), spotHost(101)].map(f => ({ ...f, registryHealth: 'ready' as const }));

function setupScene() {
  const root = mkdtempSync(join(tmpdir(), 'individual-slot-reserve-'));
  const paths = { stateRoot: root, ledgerFile: join(root, 'train.jsonl'), tools: root, repo: root } as LivePaths;
  return {
    root,
    paths,
    [Symbol.dispose]() { rmSync(root, { recursive: true, force: true }); },
  };
}

function makeCars(root: string, count: number): Car[] {
  const cars: Car[] = [];
  for (let i = 1; i <= count; i++) {
    const head = i.toString(16).padStart(40, 'a');
    const receipt = join(root, 'PREGATE-GREEN', `${i}-${head.slice(0, 12)}-sim`);
    mkdirSync(receipt, { recursive: true });
    writeFileSync(join(receipt, 'receipt.json'), JSON.stringify({ pr: i, head, status: 'GATES_PASS_REVIEW_REQUIRED' }));
    cars.push({ pr: i, head, receipt, files: [`src/part-${i}.ts`], changedLines: 1, priorRefusals: 0 });
  }
  return cars;
}

test('C1/E1/U1 · 8 ready cars fan out with cached probe; no host exceeds measured slot cap (2 and 2) and all 8 land', async () => {
  using s = setupScene();
  const hosts = [spotHost(0, 48, 44), spotHost(1, 48, 44)];
  const ranked = hosts.map(h => h.host);
  const probeCalls: Record<string, number> = {};
  let t = 1_000_000;
  const probe = cachedSlotProbe(async (host) => {
    probeCalls[host] = (probeCalls[host] ?? 0) + 1;
    return { status: 0, stdout: probeStdout(48, 44, 0, 0) };
  }, slots.probeCacheSec!, () => t);
  const slotReserve = createTscSlotReserve({
    probe,
    slots,
    hostKind: (h) => reserveKindOf(hosts.find(x => x.host === h)),
    now: () => t,
  });

  const inFlight: Record<string, number> = { 'spot-0': 0, 'spot-1': 0 };
  const peak: Record<string, number> = { 'spot-0': 0, 'spot-1': 0 };
  const dispatched: string[] = [];

  const lane = individualLane({
    now: () => t,
    ledger: () => {},
    history: () => [{ at: new Date(t - policy.individual!.stallMs - 1000).toISOString(), event: 'train.landed' }],
    main: async () => 'main-0',
    build: async (base, cars) => ({ merged: [...cars], conflicts: [], commit: `${base}+${cars[0]!.head}` }),
    fast: {
      cut: () => false,
      async check(commit, main, cars, signal, excluded) {
        const result = await runShard(s.paths, policy, 'tsc', { host: '', spot: true }, commit, main, cars, undefined, undefined, {
          fast: true,
          signal,
          excluded,
          gates: ranked,
          resources: { facts: [spotHost(-1, 64, 60), ...hosts], ranked, slots, evidence: evidence() },
          slotReserve,
          execute: async (_cmd, args) => {
            const hostArg = args[args.indexOf('--hosts') + 1]!;
            dispatched.push(hostArg);
            inFlight[hostArg] = (inFlight[hostArg] ?? 0) + 1;
            peak[hostArg] = Math.max(peak[hostArg] ?? 0, inFlight[hostArg]!);
            expect(inFlight[hostArg]!).toBeLessThanOrEqual(2);
            await new Promise(resolve => setTimeout(resolve, 15));
            inFlight[hostArg]!--;
            return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
          },
        });
        return { ...result, verdict: result.verdict === 'preempted' ? 'unmeasured' : result.verdict };
      },
      async post() {},
    },
    verifyReceipt: async c => ({ reviewRequired: false, receipt: c.receipt, head: c.head }),
    land: async (_c, r) => ({ landed: true, detail: 'merged', mergeSha: `merge-${r.commit}` }),
  }, s.root);

  const cars = makeCars(s.root, 8);
  const selected = lane.select(cars, policy);
  expect(selected).toHaveLength(8);

  const res = await lane.runner(() => false)(selected, { pickPolicy: policy });
  expect(res.landed).toHaveLength(8);
  expect(dispatched).toHaveLength(8);
  // Cached probe reused across all 8 cars: 1 probe per host.
  expect(probeCalls).toEqual({ 'spot-0': 1, 'spot-1': 1 });
  // Both hosts used up to their measured cap (2), never exceeding it.
  expect(peak['spot-0']).toBe(2);
  expect(peak['spot-1']).toBe(2);
  expect(inFlight).toEqual({ 'spot-0': 0, 'spot-1': 0 });
  expect(slotReserve.inFlight('spot-0')).toBe(0);
  expect(slotReserve.inFlight('spot-1')).toBe(0);
});

test('C2/E2 · throwing or aborting a check releases its reserved slot so the next waiting car takes it', async () => {
  using s = setupScene();
  // One host with cap 1 (via mem_reserve_gb knob = 36 on 48 GB host -> floor((48-36)/9) = 1).
  const host = spotHost(0, 48, 46);
  const knobHost: HostFact = { ...host, guardian: { capacity: { memGb: 48, [KNOB.memReserveGb]: 36 } } };
  const ranked = [knobHost.host];
  const probe = cachedSlotProbe(async () => ({ status: 0, stdout: probeStdout(48, 46, 0, 0) }), slots.probeCacheSec!);
  const slotReserve = createTscSlotReserve({
    probe,
    slots,
    hostKind: () => reserveKindOf(knobHost),
    knobs: () => knobHost,
  });

  let call = 0;
  const runOne = (pr: number, signal?: AbortSignal) => runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit', 'main',
    [{ pr, head: `h${pr}`, files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      signal,
      gates: ranked,
      resources: { facts: [knobHost], ranked, slots, evidence: evidence() },
      slotReserve,
      execute: async (_cmd, _args, opts) => {
        const idx = ++call;
        if (idx === 1) throw new Error('synthetic ssh crash');
        if (idx === 2) {
          await new Promise((_, reject) => {
            opts.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        }
        return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
      },
    },
  );

  // 1) First check throws while second check is waiting for the 1 slot -> slot released, second check runs.
  const ac2 = new AbortController();
  const p1 = runOne(1).catch(e => ({ error: String(e) }));
  const p2 = runOne(2, ac2.signal).catch(e => ({ error: String(e) }));
  const r1 = await p1;
  expect(r1).toHaveProperty('error');
  // Second check is now in-flight on the 1 slot; abort it and ensure third check acquires the released slot.
  await new Promise(r => setTimeout(r, 10));
  expect(slotReserve.inFlight('spot-0')).toBe(1);
  const p3 = runOne(3);
  ac2.abort();
  await p2;
  const r3 = await p3;
  expect(r3.verdict).toBe('green');
  expect(slotReserve.inFlight('spot-0')).toBe(0);
});

test('R3-1a · late dispatch (after the probe started) is added to the probe count', async () => {
  const host = spotHost(0, 48, 44);
  let resolveProbe!: (v: { status: number | null; stdout: string }) => void;
  let probeCalls = 0;
  const probe = cachedSlotProbe(() => {
    probeCalls++;
    return new Promise<{ status: number | null; stdout: string }>((r) => { resolveProbe = r; });
  }, slots.probeCacheSec!);
  const slotReserve = createTscSlotReserve({
    probe,
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(host),
  });

  // Probe #1 starts in-flight; a1 and a2 both share it and dispatch AFTER it started.
  const p1 = slotReserve.acquire(['spot-0'], { timeoutMs: 200 });
  const p2 = slotReserve.acquire(['spot-0'], { timeoutMs: 200 });
  resolveProbe({ status: 0, stdout: probeStdout(48, 44, 0, 0) });
  const [a1, a2] = await Promise.all([p1, p2]);
  expect(a1.ok && a2.ok).toBe(true);
  expect(probeCalls).toBe(1);
  expect(slotReserve.inFlight('spot-0')).toBe(2);

  // A 3rd acquire reuses cached probe #1 (tscN=0), adds both late dispatches (0+2=2), and times out.
  const a3 = await slotReserve.acquire(['spot-0'], { timeoutMs: 50 });
  expect(a3).toEqual({ ok: false, reason: 'timeout' });
  if (a1.ok) a1.release();
  if (a2.ok) a2.release();
});

test('R3-1b · cache expiry: fresh probe that now includes the job does not double-count it', async () => {
  const host = spotHost(0, 48, 44);
  let t = 1_000_000;
  let probeCalls = 0;
  const probe = cachedSlotProbe(async () => {
    probeCalls++;
    // Probe #1: 0 running; probe #2 (after a1): 1 running; probe #3+ (after a1 & a2): 2 running.
    const running = Math.min(2, probeCalls - 1);
    return { status: 0, stdout: probeStdout(48, 44, running, 0) };
  }, slots.probeCacheSec!, () => t);
  const slotReserve = createTscSlotReserve({
    probe,
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(host),
  });

  const a1 = await slotReserve.acquire(['spot-0'], { timeoutMs: 100 });
  expect(a1.ok).toBe(true);
  expect(slotReserve.inFlight('spot-0')).toBe(1);
  if (a1.ok) a1.confirmStarted();

  // Expire probe cache; fresh probe #2 starts AFTER a1 confirmed started and reports tscN=1.
  t += (slots.probeCacheSec! + 1) * 1000;
  const a2 = await slotReserve.acquire(['spot-0'], { timeoutMs: 100 });
  expect(probeCalls).toBe(2);
  // Must NOT double-count a1 (1 + 1 = 2); cap is 2 so a2 acquires the 2nd slot.
  expect(a2.ok).toBe(true);
  expect(slotReserve.inFlight('spot-0')).toBe(2);

  // a3 reuses probe #2 (tscN=1) and adds only a2 (dispatched after probe #2) -> 1 + 1 = 2 (full).
  const a3 = await slotReserve.acquire(['spot-0'], { timeoutMs: 60 });
  expect(a3).toEqual({ ok: false, reason: 'timeout' });

  if (a1.ok) a1.release();
  if (a2.ok) a2.release();
});

test('R2-2 · runShard stays unmeasured and does not run unreserved when every probe fails', async () => {
  using s = setupScene();
  const hosts = [spotHost(0, 48, 44), spotHost(1, 48, 44)];
  const ranked = hosts.map(h => h.host);
  const slotReserve = createTscSlotReserve({
    probe: async () => ({ status: 255, stdout: '' }),
    slots,
    hostKind: (h) => reserveKindOf(hosts.find(x => x.host === h)),
  });

  let executeCalls = 0;
  const res = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit', 'main',
    [{ pr: 1, head: 'h1', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      gates: ranked,
      resources: { facts: hosts, ranked, slots, evidence: evidence() },
      slotReserve,
      execute: async () => {
        executeCalls++;
        return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
      },
    },
  );
  expect(res.verdict).toBe('unmeasured');
  expect(executeCalls).toBe(0);
});

test('R2-3 · host full of outside work re-probes and waits within deadline instead of failing at once', async () => {
  const host = spotHost(0, 48, 44);
  let probeCalls = 0;
  const probe = cachedSlotProbe(async () => {
    probeCalls++;
    // First probe sees outside tscN=2 (full); subsequent probes see outside work finished.
    return { status: 0, stdout: probeStdout(48, 44, probeCalls === 1 ? 2 : 0, 0) };
  }, slots.probeCacheSec!);
  const slotReserve = createTscSlotReserve({
    probe,
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(host),
  });

  const acquired = await slotReserve.acquire(['spot-0'], { timeoutMs: 250 });
  expect(acquired.ok).toBe(true);
  expect(probeCalls).toBeGreaterThanOrEqual(2);
  if (acquired.ok) acquired.release();
});

test('R2-4 · slot acquisition and run share one deadline in runShard', async () => {
  using s = setupScene();
  const host = spotHost(0, 48, 46);
  const knobHost: HostFact = { ...host, guardian: { capacity: { memGb: 48, [KNOB.memReserveGb]: 36 } } };
  const ranked = [knobHost.host];
  const slotReserve = createTscSlotReserve({
    probe: cachedSlotProbe(async () => ({ status: 0, stdout: probeStdout(48, 46, 0, 0) }), slots.probeCacheSec!),
    slots,
    hostKind: () => reserveKindOf(knobHost),
    knobs: () => knobHost,
  });

  const blocker = await slotReserve.acquire(ranked, { timeoutMs: 200 });
  expect(blocker.ok).toBe(true);
  setTimeout(() => { if (blocker.ok) blocker.release(); }, 80);

  let runTimeoutMs: number | undefined;
  const res = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit', 'main',
    [{ pr: 1, head: 'h1', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 160,
      gates: ranked,
      resources: { facts: [knobHost], ranked, slots, evidence: evidence() },
      slotReserve,
      execute: async (_cmd, _args, opts) => {
        runTimeoutMs = opts.timeoutMs;
        return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
      },
    },
  );
  expect(res.verdict).toBe('green');
  expect(runTimeoutMs).toBeDefined();
  expect(runTimeoutMs!).toBeLessThan(120);
});

test('R3-2a · slow probe races the deadline and times out without overrunning', async () => {
  const host = spotHost(0, 48, 44);
  const slotReserve = createTscSlotReserve({
    probe: () => new Promise(resolve => setTimeout(() => resolve({ status: 0, stdout: probeStdout(48, 44, 0, 0) }), 500)),
    slots,
    hostKind: () => reserveKindOf(host),
  });

  const start = Date.now();
  const res = await slotReserve.acquire(['spot-0'], { timeoutMs: 40 });
  const elapsed = Date.now() - start;
  expect(res).toEqual({ ok: false, reason: 'timeout' });
  expect(elapsed).toBeLessThan(200);
});

test('R3-2b · slot that frees too late (after deadline) times out without acquiring', async () => {
  const host = spotHost(0, 48, 46);
  const knobHost: HostFact = { ...host, guardian: { capacity: { memGb: 48, [KNOB.memReserveGb]: 36 } } };
  let remoteTsc = 0;
  const slotReserve = createTscSlotReserve({
    probe: cachedSlotProbe(async () => ({ status: 0, stdout: probeStdout(48, 46, remoteTsc, 0) }), slots.probeCacheSec!),
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(knobHost),
    knobs: () => knobHost,
  });

  const blocker = await slotReserve.acquire(['spot-0'], { timeoutMs: 100 });
  expect(blocker.ok).toBe(true);
  remoteTsc = 1;
  const releaseTimer = setTimeout(() => {
    remoteTsc = 0;
    if (blocker.ok) blocker.release();
  }, 120);

  const res = await slotReserve.acquire(['spot-0'], { timeoutMs: 40 });
  expect(res).toEqual({ ok: false, reason: 'timeout' });
  expect(slotReserve.inFlight('spot-0')).toBe(1);

  clearTimeout(releaseTimer);
  if (blocker.ok) blocker.release();
});

test('R4-1 · reserve → probe (job not visible yet) → the next request must NOT get the slot', async () => {
  // 1-slot host: reserve a1, expire cache, fresh probe still reports tscN=0 (remote tsc not started yet).
  const baseHost = spotHost(0, 48, 46);
  const oneSlotHost: HostFact = { ...baseHost, guardian: { capacity: { memGb: 48, [KNOB.memReserveGb]: 36 } } };
  let t = 1_000_000;
  let probeCalls = 0;
  const probe1 = cachedSlotProbe(async () => {
    probeCalls++;
    return { status: 0, stdout: probeStdout(48, 46, 0, 0) };
  }, slots.probeCacheSec!, () => t);
  const reserve1 = createTscSlotReserve({
    probe: probe1,
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(oneSlotHost),
    knobs: () => oneSlotHost,
  });

  const a1 = await reserve1.acquire(['spot-0'], { timeoutMs: 100 });
  expect(a1.ok).toBe(true);
  // Cache expires; fresh probe #2 runs before a1's remote tsc is visible (tscN=0).
  t += (slots.probeCacheSec! + 1) * 1000;
  const a2 = await reserve1.acquire(['spot-0'], { timeoutMs: 60 });
  expect(probeCalls).toBeGreaterThanOrEqual(2);
  expect(a2).toEqual({ ok: false, reason: 'timeout' });
  if (a1.ok) a1.release();

  // 2-slot host with 1 outside job (tscN=1) and 1 unstarted reservation (b1):
  // fresh probe still sees tscN=1 (outside job only, b1 not visible yet) -> b2 must NOT get the slot.
  const twoSlotHost = spotHost(0, 48, 44);
  let countedIds: string[] = [];
  let remoteTsc = 1;
  const probe2 = cachedSlotProbe(async () => ({
    status: 0,
    stdout: probeStdout(48, 44, remoteTsc, 0),
    countedIds,
  }), slots.probeCacheSec!, () => t);
  const reserve2 = createTscSlotReserve({
    probe: probe2,
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(twoSlotHost),
  });

  const b1 = await reserve2.acquire(['spot-0'], { timeoutMs: 100 });
  expect(b1.ok).toBe(true);
  t += (slots.probeCacheSec! + 1) * 1000;
  const b2Blocked = await reserve2.acquire(['spot-0'], { timeoutMs: 60 });
  expect(b2Blocked).toEqual({ ok: false, reason: 'timeout' });

  // Once a fresh probe actually sees b1's per-reservation marker (and remote tscN=2),
  // b1 is released from the added count (not double-counted), and if outside work finishes (tscN=1), b2 acquires.
  if (b1.ok) countedIds = [b1.id];
  remoteTsc = 1;
  t += (slots.probeCacheSec! + 1) * 1000;
  const b2 = await reserve2.acquire(['spot-0'], { timeoutMs: 100 });
  expect(b2.ok).toBe(true);
  if (b1.ok) b1.release();
  if (b2.ok) b2.release();
});

test('R4-2 · 10 s finishing grace stays inside one deadline', async () => {
  using s = setupScene();
  const host = spotHost(0, 48, 46);
  const ranked = [host.host];

  // 1) With > 10 s remaining, runShard gives sh (remaining - 10_000) ms and killGraceMs = 10_000 ms.
  let seenOpts: { timeoutMs: number; killGraceMs?: number } | undefined;
  const res1 = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit', 'main',
    [{ pr: 1, head: 'h1', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 15_000,
      now: () => 0,
      gates: ranked,
      resources: { facts: [host], ranked, slots, evidence: evidence() },
      execute: async (_cmd, _args, opts) => {
        seenOpts = { timeoutMs: opts.timeoutMs, killGraceMs: opts.killGraceMs };
        return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
      },
    },
  );
  expect(res1.verdict).toBe('green');
  expect(seenOpts).toBeDefined();
  expect(seenOpts!.killGraceMs).toBe(10_000);
  expect(seenOpts!.timeoutMs).toBeLessThanOrEqual(5_000);
  expect(seenOpts!.timeoutMs + seenOpts!.killGraceMs!).toBeLessThanOrEqual(15_000);

  // The simulated child ignores TERM and the clock advances only when its timers fire.
  const short = await deadlineTrial(s.root, 140);
  expect(short.steps).toEqual([['SIGTERM', 70], ['SIGKILL', 140], ['result', 140]]);
  expect(short.verdict).toBe('unmeasured');
  const long = await deadlineTrial(s.root, 15_000);
  expect(long.steps).toEqual([['SIGTERM', 5_000], ['SIGKILL', 15_000], ['result', 15_000]]);
  expect(long.verdict).toBe('unmeasured');
});

test('R5-1 · REAL train/live path (runShard + liveSlotProbe): late dispatch, probe refresh, confirmStarted, and countedIds prevent losing a slot', async () => {
  using s = setupScene();
  const host = spotHost(0, 48, 44); // cap = 2
  const ranked = [host.host];

  // Part A: runShard wires confirmStarted via onStarted on a late dispatch + probe refresh (even without countedIds).
  let t = 1_000_000;
  let probeCountA = 0;
  let outsideTsc = 1;
  let job1Tsc = 0;
  let resolveProbe1!: (v: { status: number | null; stdout: string }) => void;
  const probeA = liveSlotProbe(async () => {
    probeCountA++;
    if (probeCountA === 1) {
      return new Promise<{ status: number | null; stdout: string }>((r) => { resolveProbe1 = r; });
    }
    return { status: 0, stdout: probeStdout(48, 44, outsideTsc + job1Tsc, 0) };
  }, () => t);
  const reserveA = createTscSlotReserve({
    probe: probeA,
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(host),
  });

  let startJob1!: () => void;
  let finishJob1!: () => void;
  const job1Started = new Promise<void>((r) => { startJob1 = r; });
  const job1Done = new Promise<void>((r) => { finishJob1 = r; });
  let job1Dispatched = false;
  let execCallsA = 0;

  // Launch runShard #1 while Probe #1 is in-flight -> late dispatch after Probe #1 started.
  const p1 = runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-1', 'main',
    [{ pr: 1, head: 'h1', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 1_500,
      gates: ranked,
      resources: { facts: [host], ranked, slots, evidence: evidence() },
      slotReserve: reserveA,
      execute: async (_cmd, _args, opts) => {
        execCallsA++;
        if (execCallsA === 1) {
          job1Dispatched = true;
          await job1Started;
          job1Tsc = 1;
          opts.onStarted?.();
          await job1Done;
          job1Tsc = 0;
          return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
        }
        return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
      },
    },
  );

  await new Promise(r => setTimeout(r, 10));
  expect(probeCountA).toBe(1);
  expect(job1Dispatched).toBe(false);
  resolveProbe1({ status: 0, stdout: probeStdout(48, 44, outsideTsc, 0) });
  await new Promise(r => setTimeout(r, 10));
  expect(job1Dispatched).toBe(true);
  expect(reserveA.inFlight('spot-0')).toBe(1);

  // Probe refresh BEFORE job1 has started tsc: outsideTsc=1 + 1 unconfirmed reservation = 2 (full) -> job2 blocked.
  t += (slots.probeCacheSec! + 1) * 1000;
  const p2Blocked = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-2b', 'main',
    [{ pr: 2, head: 'h2b', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 60,
      gates: ranked,
      resources: { facts: [host], ranked, slots, evidence: evidence() },
      slotReserve: reserveA,
      execute: async () => ({ rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' }),
    },
  );
  expect(probeCountA).toBeGreaterThanOrEqual(2);
  expect(p2Blocked.verdict).toBe('unmeasured');
  expect(execCallsA).toBe(1);

  // Now job1 starts tsc (confirmStarted fired via onStarted) and outside work finishes.
  // Probe refresh sees tscN=1 (job1), and must NOT double-count job1 -> job2 acquires the 2nd slot.
  outsideTsc = 0;
  startJob1();
  await new Promise(r => setTimeout(r, 10));
  t += (slots.probeCacheSec! + 1) * 1000;
  const probesBeforeP2 = probeCountA;
  const p2 = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-2', 'main',
    [{ pr: 2, head: 'h2', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 500,
      gates: ranked,
      resources: { facts: [host], ranked, slots, evidence: evidence() },
      slotReserve: reserveA,
      execute: async () => ({ rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' }),
    },
  );
  expect(probeCountA).toBeGreaterThan(probesBeforeP2);
  expect(p2.verdict).toBe('green');
  finishJob1();
  const r1 = await p1;
  expect(r1.verdict).toBe('green');
  expect(reserveA.inFlight('spot-0')).toBe(0);

  // Part B: liveSlotProbe returns countedIds from remote marker output and prevents double-counting in runShard.
  let probeCountB = 0;
  const activeRemoteIds = new Set<string>();
  const probeB = liveSlotProbe(async () => {
    probeCountB++;
    const ids = [...activeRemoteIds];
    return {
      status: 0,
      stdout: `${probeStdout(48, 44, ids.length, 0)}---SLOTS---\n${ids.join('\n')}\n`,
    };
  }, () => t);
  const firstProbe = await probeB('spot-0');
  expect(firstProbe.countedIds).toBeUndefined();
  activeRemoteIds.add('probe-check-id');
  t += (slots.probeCacheSec! + 1) * 1000;
  const secondProbe = await probeB('spot-0');
  expect(secondProbe.countedIds).toEqual(['probe-check-id']);
  activeRemoteIds.clear();
  t += (slots.probeCacheSec! + 1) * 1000;

  const reserveB = createTscSlotReserve({
    probe: probeB,
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(host),
  });
  let releaseB1!: () => void;
  const b1Done = new Promise<void>((r) => { releaseB1 = r; });
  let b1SlotId: string | undefined;
  let b1Ready!: () => void;
  const b1Entered = new Promise<void>((r) => { b1Ready = r; });

  const bp1 = runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-b1', 'main',
    [{ pr: 3, head: 'h3', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 1_500,
      gates: ranked,
      resources: { facts: [host], ranked, slots, evidence: evidence() },
      slotReserve: reserveB,
      execute: async (_cmd, _args, opts) => {
        b1SlotId = opts.env?.LAND_TSC_SLOT_ID;
        if (b1SlotId) activeRemoteIds.add(b1SlotId);
        b1Ready();
        await b1Done;
        if (b1SlotId) activeRemoteIds.delete(b1SlotId);
        return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
      },
    },
  );
  await b1Entered;
  expect(b1SlotId).toBeDefined();
  t += (slots.probeCacheSec! + 1) * 1000;
  const probesBeforeB2 = probeCountB;
  const bp2 = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-b2', 'main',
    [{ pr: 4, head: 'h4', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 500,
      gates: ranked,
      resources: { facts: [host], ranked, slots, evidence: evidence() },
      slotReserve: reserveB,
      execute: async () => ({ rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' }),
    },
  );
  expect(probeCountB).toBeGreaterThan(probesBeforeB2);
  expect(bp2.verdict).toBe('green');
  releaseB1();
  expect((await bp1).verdict).toBe('green');
  expect(reserveB.inFlight('spot-0')).toBe(0);
});

test('R5-2 · count reads 0 → marker appears → next request must not get the slot (markers read first, count second)', async () => {
  using s = setupScene();
  const host = spotHost(0, 36, 34); // cap = 1 with reserve=24, tsc=10
  const cap1Slots = { ...slots, pollSec: 0.02, memReserveGateSpotGb: 24, memGb: { ...slots.memGb, tsc: 10 } };
  const ranked = [host.host];

  const remoteHome = join(s.root, 'remote-home');
  const slotsDir = join(remoteHome, '.cache', 'op-enqueue-tsc', 'slots');
  const remoteBin = join(s.root, 'remote-bin');
  mkdirSync(slotsDir, { recursive: true });
  mkdirSync(remoteBin, { recursive: true });

  // Mock pgrep: returns 0 matches (exit 1), and on the first tsc probe writes the pending marker AFTER reading 0.
  let pendingMarkerId = '';
  const pgrepPath = join(remoteBin, 'pgrep');
  writeFileSync(pgrepPath, [
    '#!/bin/sh',
    'case "$*" in',
    '  *tsc*)',
    '    if [ -n "${PENDING_SLOT_ID:-}" ] && [ ! -f "$HOME/.cache/op-enqueue-tsc/slots/$PENDING_SLOT_ID" ]; then',
    `      printf '%s\\n' "${process.pid}" > "$HOME/.cache/op-enqueue-tsc/slots/$PENDING_SLOT_ID"`,
    '    fi',
    '    exit 1',
    '    ;;',
    '  *) exit 1 ;;',
    'esac',
    '',
  ].join('\n'));
  chmodSync(pgrepPath, 0o755);

  let t = 2_000_000;
  let probeCalls = 0;
  const probe = liveSlotProbe(async (_host, cmd) => {
    probeCalls++;
    const res = await sh('sh', ['-c', cmd], {
      env: {
        ...process.env,
        HOME: remoteHome,
        PATH: `${remoteBin}:${process.env.PATH ?? ''}`,
        ...(pendingMarkerId ? { PENDING_SLOT_ID: pendingMarkerId } : {}),
      },
      timeoutMs: 5_000,
    });
    const marker = '---PROBE---';
    const idx = res.out.indexOf(marker);
    const body = idx >= 0 ? res.out.slice(idx + marker.length).trim().split(/\r?\n/) : [];
    const normalized = idx >= 0 && body.length === 4
      ? `${res.out.slice(0, idx + marker.length)}\n${kb(36)}\n${kb(34)}\n${body[2]}\n${body[3]}\n`
      : res.out;
    return { status: res.rc, stdout: normalized };
  }, () => t);

  const reserve = createTscSlotReserve({
    probe,
    slots: cap1Slots,
    hostKind: () => reserveKindOf(host),
  });

  let releaseJob1!: () => void;
  const job1Done = new Promise<void>((r) => { releaseJob1 = r; });
  let job1Ready!: () => void;
  const job1Entered = new Promise<void>((r) => { job1Ready = r; });
  let execCalls = 0;

  // The probe reads the started markers on both sides of the count.
  expect(LIVE_SLOT_PROBE_CMD.indexOf('b=$(started)')).toBeLessThan(LIVE_SLOT_PROBE_CMD.indexOf(SLOT_PROBE));
  expect(LIVE_SLOT_PROBE_CMD.lastIndexOf('a=$(started)')).toBeGreaterThan(LIVE_SLOT_PROBE_CMD.indexOf(SLOT_PROBE));

  const p1 = runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-1', 'main',
    [{ pr: 1, head: 'h1', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 2_000,
      gates: ranked,
      resources: { facts: [host], ranked, slots: cap1Slots, evidence: evidence() },
      slotReserve: reserve,
      execute: async (_cmd, _args, opts) => {
        execCalls++;
        opts.onStarted?.();
        pendingMarkerId = opts.env?.LAND_TSC_SLOT_ID ?? '';
        job1Ready();
        await job1Done;
        rmSync(join(slotsDir, pendingMarkerId), { force: true });
        return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' };
      },
    },
  );

  await job1Entered;
  expect(pendingMarkerId).not.toBe('');
  expect(reserve.inFlight('spot-0')).toBe(1);

  // Expire cache: probe runs LIVE_SLOT_PROBE_CMD -> markers read first (empty), then pgrep reads 0 and writes marker.
  // Next request must NOT get the slot.
  t += (cap1Slots.probeCacheSec! + 1) * 1000;
  const p2 = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-2', 'main',
    [{ pr: 2, head: 'h2', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 120,
      gates: ranked,
      resources: { facts: [host], ranked, slots: cap1Slots, evidence: evidence() },
      slotReserve: reserve,
      execute: async () => { execCalls++; return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' }; },
    },
  );
  expect(probeCalls).toBeGreaterThanOrEqual(2);
  expect(p2.verdict).toBe('unmeasured');
  expect(execCalls).toBe(1);

  // Expire cache again: now marker is already on disk while pgrep still reads 0 (tsc not spawned yet).
  // Next request must STILL not get the slot.
  t += (cap1Slots.probeCacheSec! + 1) * 1000;
  const p2b = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-2b', 'main',
    [{ pr: 3, head: 'h3', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 120,
      gates: ranked,
      resources: { facts: [host], ranked, slots: cap1Slots, evidence: evidence() },
      slotReserve: reserve,
      execute: async () => { execCalls++; return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' }; },
    },
  );
  expect(p2b.verdict).toBe('unmeasured');
  expect(execCalls).toBe(1);

  // Release job1 -> marker removed -> job3 acquires and completes.
  releaseJob1();
  expect((await p1).verdict).toBe('green');
  expect(reserve.inFlight('spot-0')).toBe(0);

  t += (cap1Slots.probeCacheSec! + 1) * 1000;
  const p3 = await runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, 'commit-3', 'main',
    [{ pr: 4, head: 'h4', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }],
    undefined, undefined,
    {
      fast: true,
      timeoutMs: 1_000,
      gates: ranked,
      resources: { facts: [host], ranked, slots: cap1Slots, evidence: evidence() },
      slotReserve: reserve,
      execute: async () => { execCalls++; return { rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' }; },
    },
  );
  expect(p3.verdict).toBe('green');
  expect(execCalls).toBe(2);
});

// The login shell of a Mac host is zsh, of a Linux host bash; both run the real probe text.
for (const shell of ['sh', '/bin/bash', '/bin/zsh'].filter(x => x === 'sh' || existsSync(x))) test(`R7-1 · ${shell}: one outside tsc + my marker without a compiler = two jobs, so cap 2 gives no third slot`, async () => {
  using s = setupScene();
  const host = spotHost(0, 48, 44); // cap = 2
  const home = join(s.root, 'home'), bin = join(s.root, 'bin'), table = join(s.root, 'procs');
  const slotsDir = join(home, '.cache', 'op-enqueue-tsc', 'slots');
  mkdirSync(slotsDir, { recursive: true }); mkdirSync(bin, { recursive: true });
  // The host's process table: «pid parent name», read by the pgrep the probe calls.
  const procs = (...rows: string[]) => writeFileSync(table, rows.map(r => r + '\n').join(''));
  writeFileSync(join(bin, 'pgrep'), [
    '#!/bin/sh', 'parent=; pattern=', 'while [ $# -gt 0 ]; do case "$1" in -P) parent=$2; shift 2;; -f) pattern=$2; shift 2;; *) shift;; esac; done',
    `awk -v P="$parent" -v F="$pattern" '(P=="" || $2==P) && (F=="" || (index(F,"sc --noEmit") && $3=="tsc")) {print $1; n++} END{exit n?0:1}' "${table}"`, ''].join('\n'));
  chmodSync(join(bin, 'pgrep'), 0o755);
  let t = 3_000_000;
  const seen: string[] = [];
  const reserve = createTscSlotReserve({
    probe: liveSlotProbe(async (_host, cmd) => {
      const res = await sh(shell, ['-c', cmd], { env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH ?? ''}` }, timeoutMs: 5_000 });
      const [ids, body] = res.out.split('---PROBE---\n');
      const counts = body!.trim().split('\n').slice(2);
      seen.push(`${ids!.trim() ? 'counted' : '-'}/${counts[0]}`);
      return { status: res.rc, stdout: `${ids}---PROBE---\n${kb(48)}\n${kb(44)}\n${counts.join('\n')}\n` };
    }, () => t),
    slots: { ...slots, pollSec: 0.02 },
    hostKind: () => reserveKindOf(host),
  });
  let ran = 0;
  const check = (pr: number, timeoutMs: number, execute: () => Promise<{ rc: number; out: string }>, onId?: (id: string) => void) => runShard(
    s.paths, policy, 'tsc', { host: '', spot: true }, `commit-${pr}`, 'main',
    [{ pr, head: `h${pr}`, files: [], changedLines: 1, priorRefusals: 0, receipt: '' }], undefined, undefined,
    { fast: true, timeoutMs, gates: [host.host], resources: { facts: [host], ranked: [host.host], slots, evidence: evidence() }, slotReserve: reserve,
      execute: async (_cmd, _args, opts) => { ran++; onId?.(opts.env!.LAND_TSC_SLOT_ID!); return execute(); } });
  const pass = async () => ({ rc: 0, out: 'TSC_PREFLIGHT result=passed fast=complete' });

  procs('900 1 tsc');
  let finish!: () => void; let entered!: () => void;
  const done = new Promise<void>(r => { finish = r; }), started = new Promise<void>(r => { entered = r; });
  let mine = '';
  const first = check(1, 5_000, async () => { entered(); await done; return pass(); }, id => { mine = id; });
  await started;
  // The first probe of a host without any marker still answers.
  expect(seen).toEqual(['-/1']);
  writeFileSync(join(slotsDir, mine), '100\n');
  procs('900 1 tsc', '100 1 radius');
  t += (slots.probeCacheSec! + 1) * 1000;
  expect((await check(2, 400, pass)).verdict).toBe('unmeasured');
  expect(ran).toBe(1);
  expect(seen.at(-1)).toBe('-/1');
  // My compiler runs (under a wrapper) and the outside one ended: the count holds mine, so it is not added twice.
  procs('100 1 radius', '101 100 wrapper', '102 101 tsc');
  t += (slots.probeCacheSec! + 1) * 1000;
  expect((await check(3, 2_000, pass)).verdict).toBe('green');
  expect(seen.at(-1)).toBe('counted/1');
  finish();
  expect((await first).verdict).toBe('green');
  expect(reserve.inFlight(host.host)).toBe(0);
});

test('R7-2 · the reserved host fills up before the check starts: its slot is given back and the check runs on the next host', async () => {
  using s = setupScene();
  const hosts = [spotHost(0), spotHost(1)], ranked = hosts.map(h => h.host);
  const reserve = createTscSlotReserve({
    probe: async () => ({ status: 0, stdout: probeStdout(48, 44, 0, 0) }), slots: { ...slots, pollSec: 0.02 }, hostKind: h => reserveKindOf(hosts.find(x => x.host === h)),
  });
  const full = { rc: 2, out: 'TSC_PREFLIGHT result=unmeasured main=m head=h host= secs=1 reason=no-free-slot' };
  const run = async (fullHosts: number) => {
    const calls: { host: string; id: string; first: number }[] = [];
    const result = await runShard(s.paths, policy, 'tsc', { host: '', spot: true }, 'commit', 'main',
      [{ pr: 1, head: `h-${fullHosts}`, files: [], changedLines: 1, priorRefusals: 0, receipt: '' }], undefined, undefined,
      { fast: true, timeoutMs: 5_000, gates: ranked, resources: { facts: [spotHost(-1, 64, 60), ...hosts], ranked, slots, evidence: evidence() }, slotReserve: reserve,
        execute: async (_cmd, args, opts) => {
          const host = args[args.indexOf('--hosts') + 1]!;
          calls.push({ host, id: opts.env!.LAND_TSC_SLOT_ID!, first: reserve.inFlight(calls[0]?.host ?? host) });
          return calls.length > fullHosts ? { rc: 0, out: `TSC_PREFLIGHT result=passed host=${host} fast=complete` } : full;
        } });
    return { result, calls };
  };
  const ok = await run(1);
  const [first, second] = ok.calls.map(c => c.host);
  expect([first, second].sort()).toEqual(ranked);
  expect(ok.calls.map(c => c.first)).toEqual([1, 0]);
  expect(ok.calls[1]!.id).not.toBe(ok.calls[0]!.id);
  expect(ok.result).toMatchObject({ verdict: 'green', measuredHost: second });
  expect(readFileSync(s.paths.ledgerFile, 'utf8')).toContain(`"event":"train.shard-resource-refusal","shard":"tsc","host":"${first}"`);
  // Every host full: each is tried once and the answer stays unmeasured.
  rmSync(s.paths.ledgerFile);
  const none = await run(2);
  expect(none.calls.map(c => c.host).sort()).toEqual(ranked);
  expect(none.result.verdict).toBe('unmeasured');
  expect(ranked.map(h => reserve.inFlight(h))).toEqual([0, 0]);
});

test('R7-3 · the first host never frees: the check gives up its wait there early and passes on the second host inside the deadline', async () => {
  using s = setupScene();
  const hosts = [spotHost(0), spotHost(1)], ranked = hosts.map(h => h.host);
  const reserve = createTscSlotReserve({
    probe: async () => ({ status: 0, stdout: probeStdout(48, 44, 0, 0) }), slots, hostKind: h => reserveKindOf(hosts.find(x => x.host === h)),
  });
  const calls: { host: string; waitedSec: number; rc: number }[] = [];
  const result = await runShard(s.paths, policy, 'tsc', { host: '', spot: true }, 'commit', 'main',
    [{ pr: 1, head: 'h1', files: [], changedLines: 1, priorRefusals: 0, receipt: '' }], undefined, undefined,
    // The policy lets a check wait 120 s for a slot; the whole budget here is 60 s.
    { fast: true, timeoutMs: 60_000, gates: ranked, resources: { facts: [spotHost(-1, 64, 60), ...hosts], ranked, slots, evidence: evidence() }, slotReserve: reserve,
      execute: async (_cmd, args, opts) => {
        // The real check runner of the child, on a clock of its own.
        const host = args[args.indexOf('--hosts') + 1]!, full = calls.length === 0;
        let t = 0;
        const io: RemoteIo = {
          createBundle: () => '/bundle', removeLocal: () => {}, copy: () => true, now: () => t, sleep: ms => { t += ms; },
          probe: () => ({ status: 0, stdout: probeStdout(48, 44, full ? 9 : 0, 0) }), hostKind: () => reserveKindOf(hosts[0]),
          ssh: () => ({ status: 0, stdout: 'TSC_PREFLIGHT result=passed fast=complete errors=0', stderr: '' }),
        };
        const r = runRemoteCheck('tsc', { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: '/repo', hosts: [host], fast: true }, io, withSlotWait(scenePolicy, opts.env!));
        const timedOut = t >= opts.timeoutMs;
        calls.push({ host, waitedSec: t / 1000, rc: timedOut ? 124 : r.rc });
        return timedOut ? { rc: 124, out: '' } : { rc: r.rc, out: r.line };
      } });
  expect(calls.map(c => c.rc)).toEqual([2, 0]);
  expect(calls[0]!.waitedSec).toBeLessThanOrEqual(slots.pollSec!);
  expect(calls.map(c => c.host).sort()).toEqual(ranked);
  expect(result.verdict).toBe('green');
  expect(ranked.map(h => reserve.inFlight(h))).toEqual([0, 0]);
});

test('E2 · a rejected slot probe falls through to the next host and is not cached across recovery', async () => {
  let spot0Ok = false;
  let spot0Calls = 0;
  const probe = cachedSlotProbe(async (host) => {
    if (host === 'spot-0') {
      spot0Calls++;
      if (!spot0Ok) throw new Error('ssh transport error');
    }
    return { status: 0, stdout: probeStdout(48, 44, 0, 0) };
  }, slots.probeCacheSec!);
  const reserve = createTscSlotReserve({ probe, slots, hostKind: () => 'gate-spot' });

  const fallback = await reserve.acquire(['spot-0', 'spot-1'], { timeoutMs: 100 });
  expect(fallback).toMatchObject({ ok: true, host: 'spot-1' });
  if (fallback.ok) fallback.release();

  const allDown = await reserve.acquire(['spot-0'], { timeoutMs: 100 });
  expect(allDown).toEqual({ ok: false, reason: 'unmeasured' });

  spot0Ok = true;
  const recovered = await reserve.acquire(['spot-0'], { timeoutMs: 100 });
  expect(recovered).toMatchObject({ ok: true, host: 'spot-0' });
  expect(spot0Calls).toBe(3);
  if (recovered.ok) recovered.release();
  expect(reserve.inFlight('spot-0')).toBe(0);
});
