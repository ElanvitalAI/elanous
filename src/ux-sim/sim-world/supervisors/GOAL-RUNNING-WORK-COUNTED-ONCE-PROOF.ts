// RUNNING-WORK-COUNTED-ONCE · test universe: the shipped guardian probe, host facts writer, desk slots and placement over a synthetic server.
// S: the desk subtracts running jobs from a server's slots. C: the slots were sized by free memory, which the running jobs had already
//    taken, so a busy server with memory left had no room. Q: is running work counted once, without filling a server past its memory?
import assert from 'node:assert/strict';
import { hostFactsEvents, probeHost } from '../../../guardian-agent/hosts.js';
import { deskHostSlots } from '../../../kit/gate-desk/host-slots.js';
import type { Job } from '../../../kit/gate-desk/index.js';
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
