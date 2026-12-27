// A failed observe is recorded by the production node, using only a failing outside device.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { doctorHome } from '../../../kit/bottleneck-doctor/cycle.js';
import { runDoctorNode } from '../../../kit/bottleneck-doctor/node.js';
import { brain, loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BOTTLENECK-OBSERVATION-FAILURE-UNKNOWN',
  title: 'A failed doctor observation records unknown',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = doctorHome(root);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: '2026-12-13T00:16:00.000Z', outcome: 'ongoing', cause: 'land-ratchet' }));
    const node = { nodeInput: { operation: 'observe' }, input: { vars: { stateRoot: root } }, outputs: {} };
    try {
      await runDoctorNode(node, { brain, observe: async () => { throw new Error('observation unavailable'); } }, loadDoctor());
      return simWorldFailure('failed observation returned success');
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'observation unavailable') return simWorldFailure('unexpected failure');
    }
    const tick = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    const ledger = join(home, 'observations.jsonl');
    const rows = existsSync(ledger) ? readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    if (tick.cause !== null || tick.outcome !== 'unmeasured' || tick.degraded !== 'tick-incomplete' || tick.previous !== null) return simWorldFailure('failed observation must leave cause unknown and expire the old diagnosis');
    if (rows.length !== 1 || rows[0].event !== 'observation-failure' || rows[0].cause !== null) return simWorldFailure('expected exactly one observation-failure event with null cause');
    const facts = { at: Date.now(), metrics: { lands_per_hour: 19, greens_per_hour: 4 }, overloadedHosts: [], throughputAt: null,
      risk: { at: '2026-12-13T00:20:00.000Z', schema: 'risk-phase@1' as const, phase: 'test', sources: {} } };
    const success = await runDoctorNode(node, { brain, observe: async () => facts }, loadDoctor());
    if (success.outcome !== 'ok' || readFileSync(ledger, 'utf8').trim().split('\n').length !== 1) return simWorldFailure('successful observation must not record a failure');
    ctx.recorder.event('doctor.observation-failure', { count: rows.length, cause: rows[0].cause });
    return { ok: true };
  },
}];
