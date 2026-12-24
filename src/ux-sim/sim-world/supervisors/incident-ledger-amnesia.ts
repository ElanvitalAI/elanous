// INCIDENT-LEDGER-AMNESIA: synthetic supervisor detections through the incident door.
import { appendFileSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { casePath } from '../../../kit/case-ledger/index.js';
import { loadIncidentPolicy, raise, raiseAll, readIncidents, resolve, tick } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-LEDGER-AMNESIA',
  title: 'Flood counters and incident clocks survive rotation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'incident-state');
    const policy = loadIncidentPolicy().policy;
    if (!policy) return simWorldFailure('policy unavailable', 'policy unavailable');
    const io = { stateRoot: root, policy };
    const start = new Date('2026-01-01T00:00:00.000Z');
    const later = new Date('2026-01-01T03:00:00.000Z');
    const inputs = Array.from({ length: 600 }, (_, i) => ({ key: `case:${i}`, by: `WATCH-${i}`, owner: 'TC', detail: 'fault' }));
    if (raiseAll(io, inputs, start).filter(r => r.outcome === 'opened').length !== 600) return simWorldFailure('600 incidents did not open', '600 incidents did not open');
    if (raiseAll(io, Array.from({ length: 3000 }, () => inputs[0]!), start).filter(r => r.outcome === 'merged').length !== 3000) return simWorldFailure('flood merges failed', 'flood merges failed');
    const path = casePath(root, policy.domain);
    const rows = readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { id: string; note?: boolean });
    if (rows.filter(row => row.id === 'case:0').length !== 1 || rows.some(row => row.note)) return simWorldFailure('merge wrote note rows', 'merge wrote note rows');
    if (readIncidents(io).find(i => i.key === 'case:0')?.meta.count !== 3001) return simWorldFailure('counter lost detections', 'counter lost detections');
    if (resolve(io, 'case:1', { by: 'TC', why: 'fixed' }, start)?.state !== 'resolved') return simWorldFailure('resolve failed', 'resolve failed');
    // Older incidents lie beyond the normal tail, both before and after the rotation.
    appendFileSync(path, `${JSON.stringify({ id: 'noise', domain: policy.domain, state: 'detected', at: start.toISOString(), by: 'OP', why: 'noise' })}\n`.repeat(5001));
    const again = raise(io, inputs[0]!, later);
    if (again.outcome !== 'merged' || again.incident?.detectedAt !== '2026-01-01T00:00:00.000Z' || again.incident.meta.deadlineAt !== '2026-01-01T01:00:00.000Z') return simWorldFailure('old incident clock reset', 'old incident clock reset');
    renameSync(path, `${path}.1`);
    const cases = readIncidents(io);
    if (cases.find(i => i.key === 'case:0')?.detectedAt !== '2026-01-01T00:00:00.000Z' || cases.find(i => i.key === 'case:1')?.state !== 'resolved') return simWorldFailure('rotation lost incident state', 'rotation lost incident state');
    if (!tick(io, later, { only: i => i.key === 'case:0' }).climbed.some(label => label.startsWith('case:0→'))) return simWorldFailure('overdue incident did not climb', 'overdue incident did not climb');
    if (readIncidents(io).find(i => i.key === 'case:1')?.state !== 'resolved') return simWorldFailure('resolved incident reopened after rotation', 'resolved incident reopened after rotation');
    ctx.recorder.event('incident-ledger', { opened: 600, merges: 3000, notes: 0, rotated: 1 });
    return { ok: true };
  },
}];
