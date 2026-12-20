import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runUpdateAllStep, type UpdateAllGraphPorts } from '../../../els/update-all-graph.js';
import { fileWaveIo, newWave } from '../../../els/update-all-wave.js';
import { updateAllRetiredSeats } from '../../../els/update-all.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UPDATE-ALL-RETIRED-OP-SEAT-BATON',
  title: 'Update waves exclude the retired eln OP tab before baton handling',
  async run(ctx) {
    const root = ctx.universeRoot;
    const wave = fileWaveIo(root);
    const sha = 'a'.repeat(40);
    let clock = Date.parse('2026-12-17T12:00:00Z');
    const calls: string[] = [];
    // One TUI names OP directly, the other only through its seat folder.
    const inferred = [
      { ownerPid: 11, seat: 'OP', workdir: join(root, 'workspace') },
      { ownerPid: 12, workdir: join(root, 'seats', 'OP') },
    ].map(row => ({ ...row, id: 'tui:' + row.ownerPid, sessionId: 'sim-' + row.ownerPid, alive: true, kind: 'tui' }));
    const inferredPanes = inferred.map(row => ({
      address: 'sim:' + row.ownerPid, host: 'sim', reach: 'local', kind: 'eln', seat: null,
      state: 'idle', pid: row.ownerPid, cwd: row.workdir,
    }));
    let includeInferred = false;
    const ports: UpdateAllGraphPorts = {
      wave, runId: 'sim-wave', input: { launch: 'cli' }, now: () => new Date(clock),
      incidents: null, liveActor: () => null,
      rail: { open: () => { throw new Error('already open'); }, close: () => {} },
      retiredSeats: () => updateAllRetiredSeats(root),
      deps: sender => ({
        sender, target: () => ({ desired: sha, installed: sha }),
        list: async () => ({
          hosts: [{ name: 'sim', reach: 'local' }],
          panes: [
            ...['sim:op1', 'sim:op2'].map(address => ({
              address, host: 'sim', reach: 'local', kind: 'eln', seat: 'OP', state: 'idle', cwd: join(root, 'OP'),
            })),
            ...(includeInferred ? inferredPanes : []),
          ],
        }),
        seats: () => includeInferred ? inferred : [],
        stampSeat: () => { calls.push('stamp'); return true; },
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
    // Two stale listings, then a pre-cutover control with no retirement and no healthy acting seat.
    for (const retired of [true, true, false]) {
      includeInferred = retired;
      writeFileSync(join(root, 'federation.yaml'), retired ? 'org:\n  seats:\n    OP: null\n' : 'org:\n  seats: {}\n');
      const w = newWave(ports.now(), 'cli');
      w.sender = 'OP';
      w.lock = { runId: ports.runId, at: ports.now().toISOString() };
      wave.write(w);
      const count = await runUpdateAllStep('enumerate', ports);
      const migration = await runUpdateAllStep('migrate', ports);
      const saved = wave.read()!;
      const observed = { retired, targets: saved.targets, rows: saved.rows, calls: [...calls] };
      ctx.recorder.event('update-all.wave', observed);
      if (count.outcome !== 'ok' || migration.outcome !== 'ok' || saved.rows.length !== (retired ? 4 : 2)
        || (retired ? saved.targets?.local !== 0 || calls.length !== 0 || !saved.engineOk
          || saved.rows.some(row => row.seat !== 'OP' || row.result !== 'skipped' || row.detail !== 'seat retired')
          : saved.targets?.local !== 2 || calls.join(',') !== 'acting-unhealthy'
            || saved.rows.some(row => row.result !== 'waiting'))) {
        return simWorldFailure(JSON.stringify(observed), 'retirement did not gate baton dispatch');
      }
    }
    return { ok: true };
  },
}];
