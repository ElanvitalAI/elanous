import { join } from 'node:path';
import { loadIncidentPolicy, raise, raiseAll, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-REAL-OWNER-BY-KIND-REST-RECENT-FLOOD',
  title: 'Recent reobservations drive flood protection',
  async run(ctx) {
    const policy = loadIncidentPolicy().policy!;
    const io: IncidentIo = { stateRoot: join(ctx.universeRoot, 'recent-flood'), policy };
    const start = new Date('2026-12-22T00:00:00Z');
    const now = new Date('2026-12-22T12:00:00Z');
    const input = (key: string) => ({ key, by: 'GUARDIAN', owner: 'TC', detail: 'fault' });
    for (let i = 0; i < 12; i++) {
      if (raise(io, input(`rail:${i}`), start).outcome !== 'opened') return simWorldFailure('initial incidents must open');
    }
    if (raise(io, input('rail:12'), now).outcome !== 'opened') return simWorldFailure('incidents without a recent reobservation must not trigger flood');
    for (let i = 0; i < 12; i++) {
      if (raise(io, input(`rail:${i}`), now).outcome !== 'merged') return simWorldFailure('reobservations must merge');
    }
    if (raise(io, input('new-kind:1'), now).outcome !== 'opened') return simWorldFailure('a new kind must open even at the recent cap');
    if (raise(io, input('rail:13'), now).outcome !== 'flooded') return simWorldFailure('recently reobserved incidents must trigger flood');
    const flood = readIncidents(io).find(i => i.key === 'flood:GUARDIAN');
    if (flood?.owner !== 'GUARDIAN' || flood.meta.folded?.kinds.rail !== 1) return simWorldFailure('flood ownership and folded kind must be preserved');
    // At exactly six hours the twelve repeats still count, one millisecond later they do not.
    for (const [name, instant, expected] of [
      ['boundary', '2026-12-22T06:00:00.000Z', 'flooded'],
      ['expired', '2026-12-22T06:00:00.001Z', 'opened'],
    ] as const) {
      const batch: IncidentIo = { stateRoot: join(ctx.universeRoot, name), policy };
      const initial = Array.from({ length: 12 }, (_, i) => input(`rail:${i}`));
      if (raiseAll(batch, initial, start).some(r => r.outcome !== 'opened')) return simWorldFailure('batch initial incidents must open');
      if (raiseAll(batch, initial, start).some(r => r.outcome !== 'merged')) return simWorldFailure('batch reobservations must merge');
      if (raiseAll(batch, [input('rail:next')], new Date(instant))[0]?.outcome !== expected) return simWorldFailure(`batch ${name} flood threshold incorrect`);
    }
    ctx.recorder.event('incident:recent-flood', { checked: true });
    return { ok: true };
  },
}];
