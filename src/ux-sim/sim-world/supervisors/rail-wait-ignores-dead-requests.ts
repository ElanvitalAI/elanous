import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { closeInterruptedRequest } from '../../../kit/stage-ledger/rail.js';
import { runUpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo } from '../../../els/update-all-wave.js';
import { openRequest, closeRequest, loadRailPolicy, throughDoor, projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import { gatherReadings, loadStageCapacity } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-WAIT-IGNORES-DEAD-REQUESTS', title: 'Rail wait excludes abandoned requests',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rail-wait');
    const policy = loadRailPolicy().policy!;
    const io = { stateRoot: root, policy, host: 'host-a' };
    const at = (minute: number) => new Date(Date.parse('2026-12-23T12:00:00Z') + minute * 60000);
    const input = (kind: string) => ({ kind, door: 'sim', actor: { actor: 'sim', basis: 'sim' } });
    const open = (kind: string, minute: number) => {
      const req = openRequest(io, input(kind), at(minute));
      if (!req.ok) throw new Error(req.reason);
      return { id: req.id, kind, door: 'sim', actor: 'sim' };
    };
    open('update-all', 0);
    const later = open('update-all', 10);
    closeRequest(io, later, { rc: 0 }, at(11));
    open('install', -110);
    open('rollback', 15);
    try { await throughDoor(io, input('self-update'), async () => { throw new Error('device died'); }, () => at(16)); } catch { /* expected */ }
    const flow = gatherReadings(root, at(20).getTime(), loadStageCapacity(), { idleWithWork: null, pregateWaiting: null, pregateRoom: null, landsPerHour: null }).flow?.['rail-install'];
    const failed = projectRail(readRailRows(root)).entries.find(e => e.kind === 'self-update');
    ctx.recorder.event('rail-wait', { flow, failed });
    if (flow?.endUnknown !== 2 || flow.queue !== 1 || JSON.stringify(flow.waits) !== '[5]') return { ok: false, diff: `rail wait: expected unknown=2 queue=1 waits=[5], got ${JSON.stringify(flow)}` };
    if (failed?.outcome !== 'failed' || !failed.endedAt) return { ok: false, diff: 'thrown execution must leave a failed end record' };
    const crashRoot = join(ctx.universeRoot, 'crashed-wave');
    const module = new URL('./rail-wait-process-fixture.ts', import.meta.url).pathname;
    const child = spawnSync(process.execPath, [module, crashRoot], { encoding: 'utf8', timeout: 15000 });
    if (child.signal !== 'SIGKILL') return { ok: false, diff: `fixture did not die: ${child.status} ${child.signal} ${child.stderr}` };
    const crashIo = { ...io, stateRoot: crashRoot };
    const rail = {
      open: () => ({ ok: false as const, reason: 'no new work', incidentKey: null }),
      close: () => {},
      recoverInterrupted: (id: string, actor: string) => closeInterruptedRequest(crashIo, { id, actor, kind: 'update-all', door: 'sim' }),
    };
    const ports = { wave: fileWaveIo(crashRoot), now: () => at(20), runId: 'next-run', input: { launch: 'cli' as const }, liveActor: () => null,
      rail, deps: () => { throw new Error('unexpected work'); }, incidents: null };
    await runUpdateAllStep('actor', ports);
    await runUpdateAllStep('actor', ports);
    const entries = projectRail(readRailRows(crashRoot)).entries;
    const results = readRailRows(crashRoot).filter(r => r.phase === 'result');
    if (entries.length !== 1 || entries[0]?.outcome !== 'failed' || !entries[0]?.endedAt || entries[0]?.rc !== null || results.length !== 1)
      return { ok: false, diff: `killed execution recovery: ${JSON.stringify({ entries, results })}` };
    const exitRoot = join(ctx.universeRoot, 'exited-door');
    const exited = spawnSync(process.execPath, [new URL('./rail-door-exit-fixture.ts', import.meta.url).pathname, exitRoot], { encoding: 'utf8', timeout: 15000 });
    const exitRows = projectRail(readRailRows(exitRoot)).entries;
    if (exited.status !== 7 || exitRows.length !== 1 || exitRows[0]?.outcome !== 'failed' || !exitRows[0]?.endedAt || exitRows[0]?.rc !== null)
      return { ok: false, diff: `door process exit must leave unknown failure: ${JSON.stringify({ status: exited.status, exitRows, stderr: exited.stderr })}` };
    return { ok: true };
  },
}];
