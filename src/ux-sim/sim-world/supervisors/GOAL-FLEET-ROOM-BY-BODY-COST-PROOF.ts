import assert from 'node:assert/strict';
import { join } from 'node:path';
import { appendAct } from '../../../kit/res-organs/world-rows-live.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { deskJobsKept, fleetRoomReader, type RunningBody } from '../../../kit/gate-desk/placement.js';
import { bodiesOf, fleetStageRoom } from '../../../kit/stage-slots/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export type Edge = 'missions-running' | 'just-placed' | 'root-disk' | 'root-disk-low' | 'little-ram' | 'msb1-17-46' | 'closed-host' | 'many-settled' | 'root-disk-unknown' | 'read-once';
/** 12-22: a worker with eight missions had RAM and cores left and no seat, and no fixed server without a data disk could take a light body. */
export function bodyCostScene(root: string, edge: Edge) {
  const now = Date.now(), at = new Date(now).toISOString(), hourAgo = new Date(now - 3_600_000).toISOString();   // not-policy: unit conversion
  const disk = edge.startsWith('root-disk');
  const passed = ['base', 'work_tree', 'eln_version', 'git_identity', ...edge === 'root-disk' ? [] : ['codex', 'codex_mirror'], 'gh', 'gh_auth', 'mission_launch', 'impl_role', 'worker_identity',
    'root_disk', 'root_scratch', 'repo_fresh', 'relay_status', 'brain_login', 'pty_spawn', 'unheld', 'tailnet_name', ...disk ? [] : ['data_disk']];
  const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0, passed };
  const f: HostFact = { host: 'worker-a', roles: ['hand'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 0, ncpu: 32, load1: edge === 'missions-running' ? 14 : edge === 'msb1-17-46' ? 24.76 : 2,
    loadAt: at, memAvailGb: edge === 'little-ram' ? 21 : edge === 'msb1-17-46' ? 327 : 60, diskFreeMb: edge === 'root-disk-unknown' ? null : (edge === 'root-disk-low' ? 33 : 105) * 1024, note: null, source: 'ledger', readiness,   // not-policy: scene facts
    capability: healMeasurements(readiness, null), ...disk ? { tags: ['role:hand', 'billing:on-demand'] } : { preemptible: true } };
  const room = fleetRoomReader(now, root, { facts: [f], evidence: [f], slots: null }, { event() {} }, true);
  const ask = (body: 'subagent' | 'child-harness' | 'codex-mission', running: readonly RunningBody[]) => room(f.host, running.length, body, running);
  const missions = (n: number, placedAt: string) => Array.from({ length: n }, () => ({ body: 'codex-mission' as const, at: placedAt }));

  if (edge === 'missions-running') {
    const eight = missions(8, hourAgo), light = ask('subagent', eight).left, heavy = ask('codex-mission', eight);   // not-policy: the 12-22 count
    assert.ok(heavy.left > 0, `eight running missions leave RAM and cores for more: ${JSON.stringify(heavy)}`);
    assert.ok(light >= heavy.left, `a light body fits wherever a mission does: ${light} against ${heavy.left}`);
  }
  if (edge === 'just-placed') {
    const settled = ask('codex-mission', missions(3, hourAgo)).left, fresh = ask('codex-mission', missions(3, at)).left;   // not-policy: scene count
    assert.ok(fresh < settled, `a mission placed just now is not in the measured RAM yet and is charged: ${fresh} against ${settled}`);
  }
  if (edge === 'msb1-17-46') {   // 32 cores at load 24.8, 327 GiB free, seven missions and one child harness: 4 more, and the stage cap must say so too
    const running = [...missions(7, hourAgo), { body: 'child-harness' as const, at: hourAgo }];   // not-policy: the 17:46 count
    const admission = ask('codex-mission', running);
    assert.equal(admission.left, 4, JSON.stringify(admission));
    assert.equal(fleetStageRoom([f], now, new Map([[f.host, running]]), running.length) - running.length, 4, 'the stage cap charges a running body once, as admission does');
  }
  if (edge === 'many-settled') {   // as many settled bodies as cores: what they cost is in the load and the RAM, their number closes nothing
    const running = missions(f.ncpu!, hourAgo), light = ask('codex-mission', running);
    assert.ok(light.left > 0, JSON.stringify(light));
    assert.equal(fleetStageRoom([f], now, new Map([[f.host, running]]), running.length) - running.length, light.left);
  }
  if (edge === 'closed-host') {   // a host that takes no new work keeps its eight goals; they do not use up the room of the open one
    const closed: HostFact = { ...f, host: 'worker-b', health: 'reserved' }, eight = missions(8, hourAgo);   // not-policy: scene count
    const alone = fleetStageRoom([f], now, new Map(), 0);
    assert.ok(alone > 0);
    assert.equal(fleetStageRoom([f, closed], now, new Map([[closed.host, eight]]), eight.length) - eight.length, alone);
    const open: HostFact = { ...f, diskFreeMb: 200 * 1024 };   // not-policy: scene facts (disk above subagent RAM limit)
    const openRoom = fleetRoomReader(now, root, { facts: [open], evidence: [open], slots: null }, { event() {} }, true);
    const oneBody = [{ body: 'child-harness' as const, at: hourAgo }];
    assert.equal(fleetStageRoom([open], now, new Map([[open.host, oneBody]]), 4) - 4, fleetStageRoom([open], now, new Map([[open.host, oneBody]]), 1) - 1, 'one batch of four goals takes one place, not four');   // not-policy: scene count
    assert.equal(fleetStageRoom([open], now, new Map([[open.host, oneBody]]), 4) - 4, openRoom(open.host, 4, 'subagent', oneBody).left, 'admission leaves the same room when four goals share one body');   // not-policy: scene count
    const fourGoals = bodiesOf({ goals: ['g1', 'g2', 'g3', 'g4'], resourceBody: 'child-harness', at: hourAgo });
    assert.equal(fleetStageRoom([open], now, new Map([[open.host, fourGoals]]), 4) - 4, openRoom(open.host, fourGoals.length, 'subagent', fourGoals).left, 'the stage cap and admission leave the same room for a multi-goal batch');   // not-policy: scene count
  }
  if (edge === 'little-ram') {   // 17:43: an idle 18-core server with 21 GiB free read «batch cap» although nothing ran on it
    const none = ask('codex-mission', []);
    assert.equal(none.left, 0);
    assert.match(none.detail ?? '', /21 GiB free .* kept for a type check/, `the refusal names the short resource: ${JSON.stringify(none)}`);
  }
  if (edge === 'read-once') {   // 12-23 21:44: each question read the whole act ledger again, and each new reader the desk's whole job list
    const failed = join(root, 'acts'), before = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = failed;
    try {
      const reader = () => fleetRoomReader(now, root, { facts: [f], evidence: [f], slots: null }, { event() {} });
      const pass = reader(), first = pass(f.host, 0, 'subagent', []);
      appendAct(failed, { action: 'spot-onboard', target: f.host, at, ok: false, line: 'the install stopped' } as Parameters<typeof appendAct>[1]);
      assert.ok(first.left > 0);
      assert.deepEqual(pass(f.host, 0, 'subagent', []), first, 'one reader decides over one reading');
      assert.equal(reader()(f.host, 0, 'subagent', []).left, 0, 'the next reader sees the failed install');
    } finally { if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before; }
    // ROOM-FACTS-ONCE: one reading for a whole pass. The bodies placed since are charged by the question, and a check another program started
    // is seen when the desk's list is a newer one.
    type Jobs = ReturnType<ReturnType<typeof deskJobsKept>>;
    let list: Jobs = []; const pass = fleetRoomReader(now, root, { facts: [f], evidence: [f], slots: null }, { event() {} }, false, () => list);
    const leftAfter = (n: number) => pass(f.host, n, 'child-harness', Array.from({ length: n }, () => ({ body: 'child-harness' as const, at }))).left, free = leftAfter(0);
    assert.ok(free > 1);
    assert.deepEqual(Array.from({ length: free + 1 }, (_, n) => leftAfter(n)), Array.from({ length: free + 1 }, (_, n) => free - n), 'each body placed in the pass takes its own place, down to none');
    list = Array.from({ length: f.ncpu! }, () => ({ status: 'running', host: f.host, startedAt: at })) as unknown as Jobs;
    assert.equal(leftAfter(0), 0, 'the same reading sees the checks a newer list holds');
    let clock = 0, reads = 0; const jobs = deskJobsKept(root, 10, () => clock, () => { reads++; return []; });
    jobs(); clock = 9; jobs(); assert.equal(reads, 1);
    clock = 10; jobs(); assert.equal(reads, 2, 'an old list is read again');
  }
  if (disk) {
    const light = ask('subagent', []), child = ask('child-harness', []);
    if (edge === 'root-disk') {
      assert.ok(light.left > 0 && child.left > 0, `a fixed server works from its root disk: ${JSON.stringify([light, child])}`);
      assert.ok(light.left <= 15, 'the free root disk bounds how many: (105 - 30) / 5');   // not-policy: scene facts
      assert.ok(fleetStageRoom([f], now, new Map(), 0) > 0, 'the stage cap opens for a server that takes child harnesses and no mission');
    } else {
      assert.deepEqual([light.left, child.left], [0, 0], 'a root disk near its floor, or one nobody measured, takes nothing');
      assert.match(light.detail ?? '', edge === 'root-disk-low' ? /^33 GiB disk free/ : /^unknown GiB disk free/);
    }
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['missions-running', 'just-placed', 'root-disk', 'root-disk-low', 'little-ram', 'msb1-17-46', 'closed-host', 'many-settled', 'root-disk-unknown', 'read-once'] as const).map(edge => ({
  id: edge === 'missions-running' ? 'GOAL-FLEET-ROOM-BY-BODY-COST-PROOF' : `FLEET-ROOM-BY-BODY-COST-${edge.toUpperCase()}`,
  title: `Fleet room by the cost of the body: ${edge}`,
  async run(ctx) { bodyCostScene(ctx.universeRoot, edge); return { ok: true }; },
}));
