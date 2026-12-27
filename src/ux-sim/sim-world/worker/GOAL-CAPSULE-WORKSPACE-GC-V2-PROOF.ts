import assert from 'node:assert/strict';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { writeWorkspace, snapshotGcRows, type WorkspaceGcPort, type WorkspaceRow } from '../../../worker/capsule-workspace-gc.js';
import type { SimWorldScenario } from '../types.js';

const GB = 1024 ** 3, now = 100000;
const policy = { yellow: 20 * GB, red: 10 * GB, grace: 1000, ttl: 1000, quota: GB, evictionOrder: ['snapshot', 'harvested', 'autopsy'] };
function world() {
  const rows: WorkspaceRow[] = [], folders: { path: string; mtime: number; bytes: number }[] = [];
  const calls: string[] = []; let free = GB; let broken = ''; let locked = false;
  const port: WorkspaceGcPort = {
    exclusive: fn => { assert.equal(locked, false); locked = true; try { return fn(); } finally { locked = false; } },
    rows: () => rows.map(r => ({ ...r })), folders: () => folders, freeBytes: () => free,
    put: r => { const i = rows.findIndex(x => x.path === r.path); if (i < 0) rows.push(r); else rows[i] = r; },
    unmount: m => { calls.push('unmount:' + m); if (m === broken) throw Error('busy'); },
    salvage: r => { calls.push('salvage:' + r.path); if (r.path === broken) throw Error('corrupt upper'); },
    remove: r => { calls.push('remove:' + r.path); free += r.bytes; rows.splice(rows.findIndex(x => x.path === r.path), 1); },
    refusal: path => { calls.push('refused:' + path); }, prescription: () => { calls.push('guardian'); },
    observe: s => { calls.push('tick:' + JSON.stringify(s)); },
  };
  const row = (path: string, extra: Partial<WorkspaceRow> = {}) => {
    const r: WorkspaceRow = { path, kind: 'capsule-ws', state: 'dead', ownerAlive: false, changedAt: 0,
      bytes: 3 * GB, upperBytes: 0, mounts: [], ...extra }; rows.push(r); return r;
  };
  const tick = () => sweepReadiness({ policy: loadReadinessPolicy(), done: null, now: () => new Date(now),
    workspaceGc: { port: () => port, policy }, writeRows: () => 1,
    hosts: [{ host: 'synthetic-worker', roles: ['hand'], hq: false, paid: false, paidApproved: false,
      health: 'healthy', priority: 1, ncpu: 1, note: null, source: 'ledger' }],
    ssh: async () => ({ status: 0, stdout: '', stderr: '', startMs: now, endMs: now }) });
  return { rows, folders, calls, port, row, tick, free: () => free, break: (path: string) => { broken = path; } };
}
async function replay() {
  const w = world();
  for (let i = 0; i < 60; i++) w.folders.push({ path: 'pad-' + i, mtime: 0, bytes: 3 * GB });
  for (let i = 0; i < 5; i++) { w.row('live-' + i, { state: 'live', ownerAlive: true }); w.folders.push({ path: 'live-' + i, mtime: 0, bytes: 3 * GB }); }
  await w.tick();
  assert.equal(w.free(), 181 * GB); assert.equal(w.rows.length, 5);
  assert.equal(w.calls.filter(c => c.startsWith('remove:')).length, 60);
  assert(w.calls.every(c => !c.startsWith('remove:live')));
  assert(w.calls.includes('tick:' + JSON.stringify({ freedBytes: 180 * GB, orphans: 60, evictions: 0, refusals: 0, removed: Array.from({ length: 60 }, (_, i) => 'pad-' + i) })));
}
async function hostLoss() {
  const w = world(); w.row('mounted', { mounts: ['/mount'] }); w.row('corrupt'); w.break('corrupt');
  await w.tick();
  assert.deepEqual(w.calls.slice(0, 3), ['unmount:/mount', 'salvage:mounted', 'remove:mounted']);
  assert.equal(w.rows[0]?.path, 'corrupt'); assert(w.calls.includes('refused:corrupt'));
  const busy = world(); busy.row('busy', { mounts: ['/busy'] }); busy.break('/busy'); await busy.tick();
  assert(!busy.calls.includes('salvage:busy')); assert.equal(busy.rows.length, 1);
}
async function redBurst() {
  const w = world(); w.row('live', { state: 'live', ownerAlive: true });
  await w.tick(); assert(w.calls.includes('guardian'));
  let writes = 0;
  assert.equal(writeWorkspace(w.port, policy, 'live', 'cow', 1, () => writes++).ok, false);
  assert.equal(writeWorkspace(w.port, policy, 'live', 'virtual', GB, () => writes++).ok, true);
  assert.equal(writeWorkspace(w.port, policy, 'live', 'virtual', 1, () => writes++).ok, false);
  assert.equal(writes, 1);
  const failed = world(); failed.row('partial', { state: 'live', ownerAlive: true });
  assert.equal(writeWorkspace(failed.port, policy, 'partial', 'virtual', GB, () => { throw Error('partial write'); }).ok, false);
  assert.equal(writeWorkspace(failed.port, policy, 'partial', 'virtual', 1, () => writes++).ok, false);
  const ladder = world(); ladder.row('autopsy', { kind: 'autopsy' }); ladder.row('harvested', { state: 'harvested' });
  ladder.port.put({ ...snapshotGcRows('', { rows: [], snapshots: [{ sha: 'snapshot', refs: 0, evictable: true }] }, () => 3 * GB)[0]!, path: 'snapshot' }); ladder.row('head', { kind: 'snapshot', refcount: 0, pinned: true });
  await ladder.tick(); assert.deepEqual(ladder.calls.filter(c => c.startsWith('remove:')), ['remove:snapshot', 'remove:harvested', 'remove:autopsy']);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-CAPSULE-WORKSPACE-GC-V2-PROOF', replay], ['CAPSULE-GC-HOST-LOSS', hostLoss], ['CAPSULE-GC-RED-BURST', redBurst],
].map(([id, run]) => ({ id: id as string, title: id as string, engines: ['graph'], run: async () => {
  try { await (run as () => Promise<void>)(); return { ok: true }; } catch (e) { return { ok: false, diff: String(e) }; }
} }));
