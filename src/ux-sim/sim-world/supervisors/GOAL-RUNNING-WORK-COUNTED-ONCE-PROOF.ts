// RUNNING-WORK-COUNTED-ONCE · test universe: the shipped guardian probe, host facts writer, desk slots and placement over a synthetic server.
// S: the desk subtracts running jobs from a server's slots. C: the slots were sized by free memory, which the running jobs had already
//    taken, so a busy server with memory left had no room. Q: is running work counted once, without filling a server past its memory?
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { liveDeskStore, liveDispatch } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { hostFactsEvents, probeHost } from '../../../guardian-agent/hosts.js';
import { deskHostSlots } from '../../../kit/gate-desk/host-slots.js';
import { dispatchLaneRoom, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RUNNING-WORK-COUNTED-ONCE-PROOF', title: 'Running work is counted once, and free memory still decides the next start',
  async run(ctx) {
    try {
      const now = Date.now(), gib = 2 ** 20, at = (min: number) => new Date(now - min * 60_000).toISOString();
      const probe = (freeGb: number, total: string | null) => probeHost('server-a', { tailnetPresence: () => 'online',
        ssh: (() => ({ status: 0, stderr: '', stdout: ['18', '2.0 2.0 2.0 1/9 1', String(freeGb * gib), String(120 * gib), '', ...(total === null ? [] : [`mem_total_kb=${total}`])].join('\n') })) as never });
      const checks = { epoch: '1', tailnet: 'ok', bun: '1', node: 'v99.0.0', git: 'git', repo: '/source', modules: '/source', native: 'ok',
        root_free_kb: String(120 * gib), disk_free_kb: String(120 * gib), mem_total_kb: String(64 * gib), root_scratch: 'ok', data_disk: 'ok', gate_mirror: 'ok', gate_runtime: 'ok',
        pty_spawn: 'ok', work_tree: 'true', git_name: 'worker', git_email: 'worker@example.invalid', worker_identity: 'ok', impl_role: 'ok', gate_role: 'ok', relay_status: 'ok', unheld: 'ok', tailnet_name: 'ok' };
      const readiness = { ...judgeReadiness(checks, loadReadinessPolicy(), 0), at: at(1), repoLagH: 0 };
      /** `before` jobs were running when memory was read a minute ago · `after` started since. */
      const look = (freeGb: number, before: number, after = 0, total: string | null = String(64 * gib), written?: unknown) => {
        const p = probe(freeGb, total);
        const capacity = (hostFactsEvents([p], [], {}, new Date(now))[0]!.actor.meta as { capacity: Record<string, unknown> }).capacity;
        if (written !== undefined) capacity.memTotalGb = written;
        const fact = { host: 'server-a', roles: ['gate', 'test-shard'], tags: ['role:gate', 'role:test-shard'], paid: false, paidApproved: false, hq: false, health: 'healthy', registryHealth: 'ready',
          priority: 1, ncpu: 18, note: null, source: 'ledger', load1: 2, memAvailGb: p.memAvailGb, diskFreeMb: 120 * 1024, loadAt: at(1), guardian: { capacity }, readiness, capability: healMeasurements(readiness, null) } as unknown as HostFact;
        const jobs = [...Array(before).fill(at(10)), ...Array(after).fill(at(0))].map(startedAt => ({ status: 'running', host: 'server-a', startedAt }) as Job);
        const cap = deskHostSlots(resolveGateRemoteSettings(undefined), now, { event: () => {}, open: () => jobs }, [fact]).capOf('server-a');
        const free = Math.max(0, cap - jobs.length);
        const starts: Record<string, number> = {};
        const order = gatePlacement(now, { event: () => {} }, ctx.universeRoot, { facts: [fact], slots: null, evidence: [fact] })({ action: 'gate-pregate', kind: 'pregate', purpose: 'pregate',
          candidates: [{ host: 'server-a', free }], starts });
        return { total: capacity.memTotalGb ?? null, free, starts: order.length ? starts['server-a'] : 0 };
      };
      // A reading taken after the desk snapshot can be lower: the seat remains real, but placement must recheck RAM.
      const admission = (latestGb: number) => {
        const p = probe(38, String(64 * gib));
        const capacity = (hostFactsEvents([p], [], {}, new Date(now))[0]!.actor.meta as { capacity: Record<string, unknown> }).capacity;
        const fact = { host: 'server-a', roles: ['gate', 'test-shard'], tags: ['role:gate', 'role:test-shard'], paid: false, paidApproved: false, hq: false, health: 'healthy', registryHealth: 'ready',
          priority: 1, ncpu: 18, note: null, source: 'ledger', load1: 2, memAvailGb: p.memAvailGb, diskFreeMb: 120 * 1024, loadAt: at(1), guardian: { capacity }, readiness, capability: healMeasurements(readiness, null) } as unknown as HostFact;
        const jobs = [{ kind: 'pregate-light', status: 'running', host: 'server-a', startedAt: at(10) } as Job];
        const cap = deskHostSlots(resolveGateRemoteSettings(undefined), now, { event: () => {}, open: () => jobs }, [fact]).capOf('server-a');
        const seat = dispatchLaneRoom('pregate', [{ host: 'server-a', free: cap, slotCap: cap }], jobs, loadJobKinds()).free.get('server-a') ?? 0;
        const fresh = { ...fact, memAvailGb: probe(latestGb, String(64 * gib)).memAvailGb, loadAt: at(0) };
        const starts: Record<string, number> = {};
        const order = gatePlacement(now, { event: () => {} }, ctx.universeRoot, { facts: [fresh], slots: null, evidence: [fresh] })({ action: 'gate-pregate', kind: 'pregate', purpose: 'pregate', candidates: [{ host: 'server-a', free: seat }], starts });
        return { seat, hosts: order, starts: starts['server-a'] ?? 0 };
      };
      const priorCases = [
        { part: 'legacy core remaining-memory admission', event: () => [admission(24), admission(38)], expect: [
          { seat: 1, hosts: [], starts: 0 }, { seat: 1, hosts: ['server-a'], starts: 1 }] },
        { part: 'legacy edge remaining-memory admission with running work', event: () => [admission(24), admission(38)], expect: [
          { seat: 1, hosts: [], starts: 0 }, { seat: 1, hosts: ['server-a'], starts: 1 }] },
        { part: 'legacy universe remaining-memory admission with running work', event: () => [admission(24), admission(38)], expect: [
          { seat: 1, hosts: [], starts: 0 }, { seat: 1, hosts: ['server-a'], starts: 1 }] },
      ];
      const dispatchObservation = (freeGb: number, fixedTotal = false) => {
        const root = mkdtempSync('/tmp/sc1334-');
        const ledger = resourceLedgerPath(root);
        const env = { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', RESOURCE_FACTS_LEDGER: ledger, ELANOUS_PHASE_OFF: '1' };
        const previous = Object.keys(env).map(k => [k, process.env[k]] as const);
        Object.assign(process.env, env);
        try {
          const stamp = at(1);
          recordWorldEvents([{ event: 'world-actor', by: 'GUARDIAN', at: stamp, actor: { id: 'host:server-a', host: 'server-a', mode: 'owner', kind: 'host', registered: true,
            meta: { roles: ['gate', 'test-shard'], tags: ['role:gate', 'role:test-shard', 'billing:fixed', 'capability:gate-mirror'], paid: true, paidApproved: true, health: 'healthy', registryHealth: 'ready', registryState: 'active' } } }] as Parameters<typeof recordWorldEvents>[0], ledger);
          recordWorldEvents(hostFactsEvents([{ ...probe(freeGb, String(64 * gib)), paid: false }], [{ id: 'host:server-a', meta: fixedTotal ? { capacity: { memGb: 64 } } : {} }], {}, new Date(now - 60_000)), ledger);
          liveWriteRows([{ host: 'server-a', row: { at: stamp, verdict: 'ready', failed: [], passed: ['base', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'eln_version', 'work_tree', 'git_identity', 'worker_identity', 'impl_role', 'pty_spawn', 'gate_runtime', 'gate_role', 'gate_mirror'] } }], ledger, new Date(now));
          const snap = stageSlotsSnapshotPath(root); mkdirSync(dirname(snap), { recursive: true });
          writeFileSync(snap, JSON.stringify({ at: new Date(now).toISOString(), stages: { test: { cap: 8, hostOrder: ['server-a'] } } }));
          resetResourceFactsCache();
          const store = liveDeskStore(root), kinds = loadJobKinds();
          const make = (pr: number) => submit(store, kinds, { kind: 'pregate-light', by: 'TC', params: { pr: String(pr), head: String(pr).padStart(40, 'a') } }, now - 600_000).job;
          const running = make(1);
          store.write({ ...running, status: 'running', host: 'server-a', startedAt: at(10), runner: { host: hostname(), pid: process.pid } });
          make(2); make(3);
          const report = liveDispatch(root, now, { launch: () => process.pid });
          const fact = resourceFacts({ ledgerPath: ledger, fresh: true, now: new Date(now) }).hosts.find(x => x.host === 'server-a');
          const capacity = fact?.guardian?.capacity as { memTotalGb?: number } | undefined;
          return { total: capacity?.memTotalGb ?? null, room: report.room.pregate ?? 0, launched: report.launched.length, hosts: report.launched.map(j => j.host), running: report.running, status: report.launched.map(j => store.read(j.key)?.status) };
        } finally {
          for (const [k, v] of previous) if (v === undefined) delete process.env[k]; else process.env[k] = v;
          resetResourceFactsCache(); rmSync(root, { recursive: true, force: true });
        }
      };
      const counted = { total: 64, room: 1, launched: 1, hosts: ['server-a'], running: 2, status: ['running'] };
      const admit = (free: number) => { const { total: _total, ...observation } = dispatchObservation(free, true); return observation; };
      const { total: _total, ...allowed } = counted;
      const blocked = { room: 1, launched: 0, hosts: [], running: 1, status: [] };
      const cases = [
        { part: 'C1.1 guardian total and desk slot count', event: () => dispatchObservation(38), expect: counted },
        { part: 'C1.2 remaining-memory admission through dispatch', event: () => [admit(24), admit(38)], expect: [blocked, allowed] },
        { part: 'E1.1 stale running-work reading counted once', event: () => dispatchObservation(38), expect: counted },
        { part: 'E1.2 remaining-memory admission with stale running work', event: () => [admit(24), admit(38)], expect: [blocked, allowed] },
        { part: 'U1.1 real dispatch counts running work once', event: () => dispatchObservation(38), expect: counted },
        { part: 'U1.2 real dispatch retains the memory check', event: () => [admit(24), admit(38)], expect: [blocked, allowed] },
        ...priorCases,
      ];
      const failures: string[] = [];
      for (const { part, event, expect } of cases) {
        try { const observed = event(); if (JSON.stringify(observed) !== JSON.stringify(expect)) failures.push(`${part}: expected ${JSON.stringify(expect)}, observed ${JSON.stringify(observed)}`); }
        catch (error) { failures.push(`${part}: expected ${JSON.stringify(expect)}, observed error ${String(error)}`); }
      }
      if (failures.length) { const message = failures.join('\u2028') + '\u2028'; process.stderr.write(message); throw new Error(message); }
      const seen = {
        idle: look(56, 0), oneRunning: look(38, 1),
        // edges: memory low · full by count while memory looks free for a moment · a start the reading has not seen · size unknown
        lowMemory: look(24, 1), threeRunning: look(54, 3), justStarted: look(38, 0, 1), sizeUnknown: look(38, 1, 0, null), sizeBroken: look(38, 1, 0, 'x'),
      };
      // a broken size in the ledger is no size: the fresh free memory still sizes the server, as before
      for (const bad of ['64', 0, -1]) assert.deepEqual({ ...look(56, 0, 0, null, bad), total: null }, seen.idle.total === 64 ? { ...seen.idle, total: null } : null, `ledger ${String(bad)}`);
      ctx.recorder.event('running.counted.once', seen);
      const starts = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.starts]));
      assert.ok(seen.idle.starts > 0 && seen.idle.starts <= 3, JSON.stringify(seen));
      assert.deepEqual({ ...starts, idle: 0 }, { idle: 0, oneRunning: 1, lowMemory: 0, threeRunning: 0, justStarted: 0, sizeUnknown: 0, sizeBroken: 0 }, JSON.stringify(seen));
      assert.deepEqual([seen.oneRunning.total, seen.sizeUnknown.total, seen.sizeBroken.total], [64, null, null]);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
