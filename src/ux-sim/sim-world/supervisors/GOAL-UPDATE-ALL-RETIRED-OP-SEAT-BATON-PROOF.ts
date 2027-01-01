import { createHash } from 'node:crypto';
import { runUpdateAllStep, type UpdateAllGraphPorts } from '../../../els/update-all-graph.js';
import { fileWaveIo, newWave } from '../../../els/update-all-wave.js';
import { retiredSeats } from '../../../nexus/world/guide/adapters/federation.js';
import { OP_ORGAN } from '../../../seat/director-seat.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-UPDATE-ALL-RETIRED-OP-SEAT-BATON-PROOF',
  title: 'Repeated retired OP tabs never dispatch a baton recovery',
  async run(ctx) {
    const wave = fileWaveIo(ctx.universeRoot);
    const sha = createHash('sha1').update(ctx.scenarioId).digest('hex');
    const host = ctx.world;
    const pane = { host, reach: 'local', state: 'idle', kind: 'eln', cwd: ctx.universeRoot };
    let clock = ctx.seed;
    // Exercise the graph override, then the engine fallback with the same stale tabs, then a live control.
    for (const source of ['graph', 'engine', 'live']) {
      const retired = source !== 'live';
      const seats = retiredSeats(retired ? 'org: { seats: { OP: null } }' : 'org: { seats: {} }');
      const calls: string[] = [];
      const named = { ...pane, address: host + ':named', seat: OP_ORGAN };
      const inferred = { ...pane, address: host + ':manifest', pid: ctx.seed || process.pid };
      const ports: UpdateAllGraphPorts = {
        wave, runId: ctx.scenarioId, input: { launch: 'cli' }, now: () => new Date(clock),
        incidents: null, liveActor: () => null,
        rail: { open: () => { throw new Error('unexpected rail open'); }, close: () => {} },
        retiredSeats: source === 'graph' ? () => seats : undefined,
        deps: sender => ({
          sender, retiredSeats: () => source === 'graph' ? new Set<string>() : seats, target: () => ({ desired: sha, installed: sha }),
          list: async () => ({ hosts: [{ name: host, reach: pane.reach }], panes: retired ? [named, inferred] : [named] }),
          seats: () => [{ id: inferred.address, sessionId: ctx.scenarioId, kind: 'tui', alive: true,
            ownerPid: inferred.pid, workdir: inferred.cwd, seat: OP_ORGAN }],
          now: () => clock, sleep: async ms => { clock += ms; },
          migrate: async seat => { calls.push('migrate ' + seat); return { status: 'failed' }; },
          baton: {
            acting: 'TC',
            hand: async () => { calls.push('hand'); return { ok: false }; },
            giveBack: async () => { calls.push('return'); return false; },
            skip: async reason => { calls.push(reason); },
          },
        }),
      };
      const w = newWave(ports.now(), 'cli');
      w.sender = OP_ORGAN;
      w.lock = { runId: ports.runId, at: ports.now().toISOString() };
      wave.write(w);
      const count = await runUpdateAllStep('enumerate', ports);
      const migration = await runUpdateAllStep('migrate', ports);
      const saved = wave.read()!;
      const observed = { source, retired, count, migration, targets: saved.targets, rows: saved.rows, waits: saved.waits, calls };
      ctx.recorder.event('update-all.baton', observed);
      const valid = retired
        ? saved.targets?.local === 0 && saved.engineOk && !calls.length && !Object.keys(saved.waits).length
          && saved.rows.length === 2 && [named, inferred].every(p => saved.rows.some(r =>
            r.tab === p.address && r.seat === OP_ORGAN && r.result === 'skipped' && r.detail === 'seat retired'))
        : saved.targets?.local === 1 && calls.join(',') === 'acting-unhealthy'
          && saved.rows.length === 1 && saved.rows[0]?.result === 'waiting';
      if (count.outcome !== 'ok' || migration.outcome !== 'ok' || !valid)
        return simWorldFailure(JSON.stringify(observed), 'OP retirement and baton dispatch disagree');
    }
    return { ok: true };
  },
}];
