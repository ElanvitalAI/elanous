import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reservedHostSettings } from '../../../cli/release-checklist-read-cli.js';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveRoom, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { gateRemoteHostCap, resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function withSimEnv<T>(root: string, fn: (ledger: string) => Promise<T>): Promise<T> {
  const ledgerRoot = mkdtempSync(join('/tmp', 'e4-desk-slots-'));
  const ledger = resourceLedgerPath(ledgerRoot);
  const prev = {
    RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER,
    ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
    ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE,
  };
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  return fn(ledger).finally(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    resetResourceFactsCache();
    rmSync(ledgerRoot, { recursive: true, force: true });
  });
}

function seedHostCapacity(ledger: string, host: string, cores: number, memGb: number, now: number): void {
  const plan = writeHost({
    op: 'add',
    host,
    by: 'loop:guardian',
    reason: 'sim host capacity',
    health: 'ready',
    capacity: { cores, memGb },
    addTags: ['role:gate', 'capability:userns'],
  }, { ledgerPath: ledger, now: new Date(now) });
  assert.equal(plan.result, 'applied', `failed to seed ${host}: ${plan.why}`);
}

function seedReady(ledger: string, hosts: readonly string[], now: number): void {
  const at = new Date(now).toISOString();
  liveWriteRows(hosts.map((host) => ({
    host,
    row: { at, verdict: 'ready', failed: [], passed: ['base', 'userns', 'gate_runtime', 'gate_role', 'gate_mirror'] },
  })) as Parameters<typeof liveWriteRows>[0], ledger, new Date(now));
  resetResourceFactsCache();
}

function makeFact(host: string, opts: { ncpu: number | null; memGb: number | null; preemptible?: boolean; ageMs?: number; now: number }): HostFact {
  const at = new Date(opts.now).toISOString();
  const readiness = { at, verdict: 'ready' as const, failed: [] as string[], passed: ['base', 'userns', 'gate_runtime', 'gate_role', 'gate_mirror'] };
  return {
    host,
    ncpu: opts.ncpu,
    guardian: { capacity: { ...(opts.ncpu != null ? { cores: opts.ncpu } : {}), ...(opts.memGb != null ? { memGb: opts.memGb } : {}) } },
    ...(opts.preemptible && opts.memGb != null ? { spotProfile: { tailnetIp: null, ramGiB: opts.memGb } } : {}),
    preemptible: !!opts.preemptible,
    memAvailGb: opts.memGb,
    loadAt: new Date(opts.now - (opts.ageMs ?? 0)).toISOString(),
    roles: ['gate'],
    priority: 1,
    health: 'healthy',
    paid: false,
    paidApproved: true,
    hq: false,
    source: 'ledger',
    note: null,
    tags: ['capability:userns'],
    readiness,
    capability: healMeasurements(readiness, undefined),
  };
}

function writeFakeE4Bin(dir: string, mode: 'busy' | 'push-failed'): string {
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, `fake-e4-${mode}.mjs`);
  const body = mode === 'busy'
    ? `const host = process.argv[process.argv.indexOf('--host') + 1] || 'unknown';
console.error(\`등록 시험 호스트 어디에도 닿지 않았다 — 실행·기록·근거 0: \${host}(busy (2 slots))\`);
process.exit(1);`
    : `const host = process.argv[process.argv.indexOf('--host') + 1] || 'unknown';
console.error(\`등록 시험 호스트 어디에도 닿지 않았다 — 실행·기록·근거 0: \${host}(push-failed rc=128)\`);
process.exit(1);`;
  writeFileSync(bin, body);
  return bin;
}

function runDeskDispatch(root: string, now: number, host: string, facts: readonly HostFact[], settings: ReturnType<typeof resolveGateRemoteSettings>) {
  const store = liveDeskStore(root);
  const kinds = loadJobKinds();
  const room = (lane: string) => lane === 'test-run'
    ? liveRoom('test-run', now, root, store, {}, {
        laneHosts: [{ host, ncpu: facts[0]?.ncpu ?? 8, load1: 0.1, capacity: null, active: 0, ok: true, why: '' }],
        facts,
        settings,
      })
    : [];
  return dispatchOnce(store, kinds, {
    nowMs: now,
    runnerHost: 'sim-hq',
    alive: () => true,
    kill: () => {},
    room,
    registryHosts: () => new Set([host]),
    launch: () => process.pid,
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'E4-DESK-READS-HOST-SLOTS',
    title: 'Desk places e4-evidence up to host slots and requeues busy without burning an infra attempt',
    async run(ctx) {
      const now = Date.parse('2026-12-22T21:10:00Z');
      const spotHost = `spot-${ctx.seed}`;
      const fixedHost = `fixed-${ctx.seed}`;
      const root = ctx.universeRoot;
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();

      return withSimEnv(root, async (ledger) => { try {
        seedHostCapacity(ledger, spotHost, 8, 64, now);
        seedHostCapacity(ledger, fixedHost, 8, 64, now);
        seedReady(ledger, [spotHost, fixedHost], now);
        // C3 + C1: spot host (8 cores, 64 GB) without a hand-written hostCaps row gets 2 slots of 21 GB from measured size,
        // and the evidence door (reservedHostSettings) reads the same isolated host facts without any injected callback.
        const spotFacts = [makeFact(spotHost, { ncpu: 8, memGb: 64, preemptible: true, now })];
        const spotSettings = resolveGateRemoteSettings({}, {} as NodeJS.ProcessEnv);
        const spotRoom = liveRoom('test-run', now, root, store, {}, {
          laneHosts: [{ host: spotHost, ncpu: 8, load1: 0.1, capacity: null, active: 0, ok: true, why: '' }],
          settings: spotSettings,
        });
        assert.equal(spotRoom[0]?.slotCap, 2, `expected spot slotCap 2, got ${JSON.stringify(spotRoom[0])}`);
        const doorSpotCap = gateRemoteHostCap(reservedHostSettings(spotSettings, spotHost), spotHost);
        assert.equal(doorSpotCap, spotRoom[0]!.slotCap, `expected door cap ${spotRoom[0]!.slotCap}, got ${doorSpotCap}`);

        // C1: explicit hostCaps row (1, below the 2 its memory holds) caps both desk placement and evidence door at 1 from the same isolated host facts.
        const fixedSettings = resolveGateRemoteSettings({ hostCaps: { [fixedHost]: 1 } }, {} as NodeJS.ProcessEnv);
        const fixedRoom = liveRoom('test-run', now, root, store, {}, {
          laneHosts: [{ host: fixedHost, ncpu: 8, load1: 0.1, capacity: null, active: 0, ok: true, why: '' }],
          settings: fixedSettings,
        });
        assert.equal(fixedRoom[0]?.slotCap, 1, `expected fixed slotCap 1, got ${JSON.stringify(fixedRoom[0])}`);
        const doorFixedCap = gateRemoteHostCap(reservedHostSettings(fixedSettings, fixedHost), fixedHost);
        assert.equal(doorFixedCap, fixedRoom[0]!.slotCap, `expected fixed door cap ${fixedRoom[0]!.slotCap}, got ${doorFixedCap}`);

        // C1: queue 6 e4-evidence jobs for the spot host; desk places at most 2 (slotCap).
        for (let i = 1; i <= 6; i++) {
          submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: `C-${i}`, version: '0.4.25', build: 'sim' } }, now);
        }
        const firstPass = runDeskDispatch(root, now, spotHost, spotFacts, spotSettings);
        assert.equal(firstPass.launched.length, 2, `expected 2 launched, got ${firstPass.launched.length}: ${JSON.stringify({ spotRoom, room: firstPass.room })}`);

        // C2: a host that answers busy does NOT burn an infra attempt or poison avoid_hosts.
        const job = store.read(firstPass.launched[0]!.key)!;
        assert.equal(job.status, 'running');
        const busyBin = writeFakeE4Bin(join(root, 'bin'), 'busy');
        const afterBusy = runJobOnce(root, job.key, () => now + 5_000, { expectedAttempt: job.attempt, e4Bin: busyBin })!;
        ctx.recorder.event('e4-busy', { status: afterBusy.status, attempt: afterBusy.attempt, infraAttempts: afterBusy.infraAttempts ?? 0, avoid: afterBusy.params.avoid_hosts ?? null });
        assert.equal(afterBusy.status, 'queued', `expected queued after busy, got ${afterBusy.status} (${afterBusy.result?.why})`);
        assert.equal(afterBusy.attempt, 1, `busy must not increment attempt, got ${afterBusy.attempt}`);
        assert.equal(afterBusy.infraAttempts ?? 0, 0, `busy must not burn infraAttempts, got ${afterBusy.infraAttempts}`);
        assert.equal(afterBusy.params.avoid_hosts, undefined, `busy must not add avoid_hosts, got ${afterBusy.params.avoid_hosts}`);
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.message : String(e));
      } });
    },
  },
  {
    id: 'E4-DESK-READS-HOST-SLOTS-STALE-EDGE',
    title: 'Stale host facts fall back to default cap and repeated busy answers never burn infra attempts',
    async run(ctx) {
      const now = Date.parse('2026-12-22T21:10:00Z');
      const host = `stale-spot-${ctx.seed}`;
      const root = ctx.universeRoot;
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();

      return withSimEnv(root, async (ledger) => { try {
        seedReady(ledger, [host], now);
        // Stale facts (> maxFactAgeMin) with no guardian.capacity.memGb fall back to default hostCap (2).
        const readinessAt = new Date(now).toISOString();
        const readiness = { at: readinessAt, verdict: 'ready' as const, failed: [] as string[], passed: ['base', 'userns', 'gate_runtime', 'gate_role', 'gate_mirror'] };
        const staleFact: HostFact = {
          host, ncpu: 8, guardian: {}, preemptible: true, memAvailGb: 64,
          loadAt: new Date(0).toISOString(), roles: ['gate'], priority: 1, health: 'healthy',
          paid: false, paidApproved: true, hq: false, source: 'ledger', note: null, tags: ['capability:userns'],
          readiness, capability: healMeasurements(readiness, undefined),
        };
        const settings = resolveGateRemoteSettings({}, {} as NodeJS.ProcessEnv);
        for (let i = 1; i <= 4; i++) {
          submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: `STALE-${i}`, version: '0.4.25', build: 'sim' } }, now);
        }
        const pass1 = runDeskDispatch(root, now, host, [staleFact], settings);
        assert.equal(pass1.launched.length, 2, `stale host must default to 2 slots, got ${pass1.launched.length}`);

        const job = store.read(pass1.launched[0]!.key)!;
        assert.equal(job.status, 'running');
        const busyBin = writeFakeE4Bin(join(root, 'bin'), 'busy');
        const busy1 = runJobOnce(root, job.key, () => now + 1_000, { expectedAttempt: 1, e4Bin: busyBin })!;
        assert.equal(busy1.status, 'queued');
        assert.equal(busy1.infraAttempts ?? 0, 0);

        // Re-dispatch and get busy a second time — still 0 infraAttempts and attempt === 1.
        const pass2 = runDeskDispatch(root, now + 2_000, host, [staleFact], settings);
        assert.equal(pass2.launched.length, 1);
        const busy2 = runJobOnce(root, job.key, () => now + 3_000, { expectedAttempt: 1, e4Bin: busyBin })!;
        assert.equal(busy2.status, 'queued');
        assert.equal(busy2.attempt, 1);
        assert.equal(busy2.infraAttempts ?? 0, 0);
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.message : String(e));
      } });
    },
  },
  {
    id: 'E4-DESK-READS-HOST-SLOTS-INFRA-EDGE',
    title: 'Real infra failures on e4-evidence still burn an infra attempt and avoid the failed host',
    async run(ctx) {
      const now = Date.parse('2026-12-22T21:10:00Z');
      const host = `broken-spot-${ctx.seed}`;
      const root = ctx.universeRoot;
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();

      return withSimEnv(root, async (ledger) => { try {
        seedReady(ledger, [host], now);
        const facts = [makeFact(host, { ncpu: 8, memGb: 64, preemptible: true, now })];
        const settings = resolveGateRemoteSettings({}, {} as NodeJS.ProcessEnv);
        submit(store, kinds, { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell: 'INFRA-1', version: '0.4.25', build: 'sim' } }, now);
        const pass1 = runDeskDispatch(root, now, host, facts, settings);
        assert.equal(pass1.launched.length, 1);

        const job = store.read(pass1.launched[0]!.key)!;
        assert.equal(job.status, 'running');
        const failBin = writeFakeE4Bin(join(root, 'bin'), 'push-failed');
        const failed = runJobOnce(root, job.key, () => now + 1_000, { expectedAttempt: 1, e4Bin: failBin })!;
        assert.equal(failed.status, 'failed');
        assert.match(failed.result?.why ?? '', /^infra no test host reached/u);

        // Next dispatch (with no room so it stays queued) requeues the infra failure with infraAttempts=1 and avoid_hosts=host.
        dispatchOnce(store, kinds, { nowMs: now + 2_000, runnerHost: 'sim-hq', alive: () => true, kill: () => {}, room: () => [], launch: () => process.pid });
        const requeued = store.read(job.key)!;
        assert.equal(requeued.status, 'queued');
        assert.equal(requeued.infraAttempts, 1);
        assert.equal(requeued.attempt, 2);
        assert.equal(requeued.params.avoid_hosts, host);
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.message : String(e));
      } });
    },
  },
];
