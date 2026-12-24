import { loadIncidentPolicy, raise, resolve as resolveIncident } from '../../../kit/incident/index.js';
import { retiredSeats as federationRetiredSeats } from '../../../nexus/world/guide/adapters/federation.js';
import { OP_ORGAN } from '../../../seat/director-seat.js';
import { simWorldFailure } from '../types.js';
// 칸: RAIL-REGULAR-FAIL-UPDATEALL-UNREACHABLE · SCENE-AUTHOR-8B6A0752EFC4E792C191F3F4
// Synthetic rail.now enters the live trigger; its simulated install supplies a real update-all report receipt.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renderUpdateAllWave, runUpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo, newWave } from '../../../els/update-all-wave.js';
import type { UpdateResultRow } from '../../../els/update-all.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const id = 'GOAL-RAIL-REGULAR-FAIL-UPDATEALL-UNREACHABLE-PROOF';
async function runCase(ctx: SimWorldScenarioContext, state: 'down' | 'retired-host' | 'retired-seat' | 'ready') {
  const root = join(ctx.universeRoot, state);
  mkdirSync(root, { recursive: true });
  const now = new Date('2026-12-19T02:00:00Z');
  const db = openTriggerRegistry(root, repo);
  const results: { rc: number; rows: string[]; stdout: string; closed: number[] }[] = [];
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', repo), { now: new Date(now.getTime() - 1000), packageRoot: repo });
    setTriggerStage(db, 'rail', 'live', now);
    appendTriggerEvent(triggerEventLedgerPath(root), 'rail.now', { actor: 'cron:rail-regular-2h', why: 'regular' }, now);
    const vars = { stateRoot: root, seatState: join(root, 'seat') };
    await tickTriggers(db, {
      vars, now: () => now, probes: defaultConditionProbes(),
      runGraph: async (_decl, _input, runId) => {
        // The fake fleet has installed the desired build and left its migration receipts on disk.
        const wave = newWave(now, 'cli');
        wave.lock = { runId, at: now.toISOString() };
        wave.actor = 'OP'; wave.railRequestId = runId;
        wave.desired = wave.installed = 'a'.repeat(40); wave.install = 'updated';
        const rows: UpdateResultRow[] = [
          { tab: 'remote:*', seat: '', result: 'failed', detail: 'remote migration failed' },
          { tab: 'remote:w/t/hand', seat: 'HAND-1', result: 'failed', detail: 'migration refused' },
        ];
        wave.remote.remote = { attempts: 1, result: 'failed', rows };
        wave.rows = [{ tab: 'local:w/t/live', seat: 'HAND-2', result: 'updated', detail: 'verified' }, ...rows];
        if (state === 'ready') {
          const ok: UpdateResultRow = { tab: 'peer:*', seat: '', result: 'updated', detail: 'verified' };
          wave.remote.peer = { attempts: 1, result: 'updated', rows: [ok], requested: 0 }; wave.rows.push(ok);
        }
        fileWaveIo(root).write(wave);
        const closed: number[] = [];
        await runUpdateAllStep('report', {
          input: { launch: 'cli' }, wave: fileWaveIo(root), now: () => now, runId,
          liveActor: () => null, deps: () => { throw new Error('unexpected migration'); },
          rail: { open: () => { throw new Error('already open'); }, close: (_, __, r) => { closed.push(r.rc); } },
          incidents: null,
          retiredSeats: () => new Set(state === 'retired-seat' ? ['HAND-1'] : []),
          registry: () => resolveFacts({ actors: null, ledger: null, policy: { hosts: {
            remote: state === 'retired-host' ? { state: 'retired' } : { registryHealth: state === 'down' ? 'down' : 'ready' },
          } } }),
        });
        const saved = fileWaveIo(root).read()!;
        const cli = renderUpdateAllWave(saved, { outcome: 'ok' }, root);
        results.push({ rc: cli.rc, rows: saved.rows.map(r => r.result), stdout: cli.stdout, closed });
        if (cli.rc === 0) { mkdirSync(join(root, 'ops-graphs'), { recursive: true }); writeFileSync(join(root, 'ops-graphs/rail.checked'), runId); }
        return { status: cli.rc === 0 ? 'done' : 'failed', runId };
      },
      postCard: async () => 'sim', scheduleAction: async () => {},
    }, { only: 'rail' });
    return { results, fires: listFires(db, 'rail').map(f => ({ status: f.status, stage: f.stage })) };
  } finally { db.close(); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Unreachable update-all failures do not trip the regular rail', async run(ctx) {
  let firstFailure: { ok: false; reason: string; diff: string } | undefined;
  for (const state of ['down', 'retired-host', 'retired-seat', 'ready'] as const) {
    const actual = await runCase(ctx, state);
    ctx.recorder.event('update-all-regular-rail', { state, ...actual });
    const result = actual.results[0];
    const live = state === 'ready';
    const expectedRows = live ? ['updated', 'failed', 'failed', 'updated'] : ['updated', 'skipped-unreachable', 'skipped-unreachable'];
    if (actual.results.length !== 1 || !result || result.rc !== (live ? 1 : 0)
      || JSON.stringify(result.closed) !== JSON.stringify([live ? 1 : 0])
      || JSON.stringify(result.rows) !== JSON.stringify(expectedRows)
      || (!live && !result.stdout.includes('skipped-unreachable'))
      || actual.fires.length !== 1 || actual.fires[0]?.stage !== 'live'
      || actual.fires[0]?.status !== (live ? 'retry-wait' : 'done')) {
      firstFailure ??= { ok: false, reason: `unexpected regular rail result for ${state}`, diff: JSON.stringify(actual) };
    }
  }
  const additional = await additionalScenario[0]!.run(ctx);
  return firstFailure ?? additional;
} }];

const additionalScenario: readonly SimWorldScenario[] = [{
  id, title: 'Installed waves skip unreachable tabs but fail live migrations',
  async run(ctx) {
    let failure: string | undefined;
    for (const state of ['down', 'retired', 'ready'] as const) {
      const root = join(ctx.universeRoot, state); mkdirSync(root, { recursive: true });
      const now = new Date('2026-12-19T00:00:00Z');
      const wave = newWave(now, 'cli');
      wave.lock = { runId: state, at: now.toISOString() };
      wave.actor = OP_ORGAN; wave.railRequestId = state;
      wave.desired = wave.installed = 'a'.repeat(40); wave.install = 'updated';
      const rows: UpdateResultRow[] = [
        { tab: 'remote:*', seat: '', result: 'failed', detail: 'remote migration failed' },
        { tab: 'remote:w/t/hand', seat: 'HAND-1', result: 'failed', detail: 'migration refused' },
      ];
      wave.remote.remote = { attempts: 1, result: 'failed', rows };
      wave.rows = [
        { tab: 'local:w/t/panel', seat: OP_ORGAN, result: 'waiting', detail: 'acting-unhealthy' },
        { tab: 'local:w/t/live', seat: 'HAND-2', result: 'updated', detail: 'verified' }, ...rows,
      ];
      fileWaveIo(root).write(wave);
      const closed: number[] = [];
      const io = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
      await runUpdateAllStep('report', {
        input: { launch: 'cli' }, wave: fileWaveIo(root), now: () => now, runId: state,
        liveActor: () => null, deps: () => { throw new Error('unexpected migration'); },
        rail: { open: () => { throw new Error('already open'); }, close: (_, __, result) => { closed.push(result.rc); } },
        incidents: { raise: (i, at) => raise(io, i, at), resolve: (key, m, at) => resolveIncident(io, key, m, at) },
        retiredSeats: () => federationRetiredSeats(`org:\n  seats:\n    ${OP_ORGAN}: null\n`),
        registry: () => resolveFacts({ actors: null, ledger: null, policy: { hosts: {
          remote: state === 'retired' ? { state } : { registryHealth: state },
        } } }),
      });
      const saved = fileWaveIo(root).read()!;
      const cli = renderUpdateAllWave(saved, { outcome: 'ok' }, root);
      const observed = { rc: cli.rc, closed, rows: saved.rows.map(row => row.result) };
      ctx.recorder.event('update-all.report', { state, ...observed });
      const expected = state === 'ready'
        ? { rc: 1, closed: [1], rows: ['skipped-unreachable', 'updated', 'failed', 'failed'] }
        : { rc: 0, closed: [0], rows: ['skipped-unreachable', 'updated', 'skipped-unreachable', 'skipped-unreachable'] };
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        const diff = `${state}: expected ${JSON.stringify(expected)} observed ${JSON.stringify(observed)}`;
        if (state !== 'down') return simWorldFailure(diff, `${state} behavior regressed`);
        failure = diff;
      }
    }
    return failure ? simWorldFailure(failure, 'down host failed migrations are not skipped') : { ok: true };
  },
}];
