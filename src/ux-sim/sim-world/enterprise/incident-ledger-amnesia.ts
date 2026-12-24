// INCIDENT-LEDGER-AMNESIA — recovery before and after rotation.
import { appendFileSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { casePath } from '../../../kit/case-ledger/index.js';
import { loadIncidentPolicy, raise, readIncidents, resolve } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENTERPRISE-INCIDENT-LEDGER-AMNESIA',
  title: 'Incident ledger retains old incidents across rotation',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'incident-state');
    const policy = loadIncidentPolicy().policy;
    if (!policy) return simWorldFailure('policy unavailable', 'policy unavailable');
    const io = { stateRoot: root, policy };
    const start = new Date('2026-01-01T00:00:00.000Z');
    const later = new Date('2026-01-01T03:00:00.000Z');
    const input = { key: 'old', owner: 'TC', by: 'OP', detail: 'old' };
    if (raise(io, input, start).outcome !== 'opened') return simWorldFailure('open failed', 'open failed');
    if (raise(io, { ...input, key: 'closed' }, start).outcome !== 'opened') return simWorldFailure('open closed failed', 'open closed failed');
    const path = casePath(root, policy.domain);
    appendFileSync(path, `${JSON.stringify({ id: 'noise', domain: policy.domain, state: 'detected', at: start.toISOString(), by: 'OP', why: 'noise' })}\n`.repeat(5001));
    const merged = raise(io, input, later);
    if (merged.outcome !== 'merged' || merged.incident?.detectedAt !== '2026-01-01T00:00:00.000Z') return simWorldFailure('old incident clock reset beyond tail', 'old incident clock reset beyond tail');
    if (resolve(io, 'closed', { by: 'TC', why: 'fixed' }, later)?.state !== 'resolved') return simWorldFailure('resolve failed', 'resolve failed');
    renameSync(path, `${path}.1`);
    const cases = readIncidents(io);
    if (cases.find(i => i.key === 'old')?.detectedAt !== '2026-01-01T00:00:00.000Z' || cases.find(i => i.key === 'closed')?.state !== 'resolved') return simWorldFailure('rotation lost incident state', 'rotation lost incident state');
    const rows = readFileSync(`${path}.1`, 'utf8').split('\n').filter(Boolean).length;
    ctx.recorder.event('incident-recovery', { rows, old: merged.outcome, closed: 'resolved' });
    return { ok: true };
  },
}];
