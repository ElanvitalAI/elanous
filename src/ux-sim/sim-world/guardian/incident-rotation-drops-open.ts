import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve } from '../../../kit/incident/index.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INCIDENT-ROTATION-DROPS-OPEN',
  title: 'Rotated open incident survives alongside current state',
  async run(ctx) {
    const policy = loadIncidentPolicy().policy;
    if (!policy?.ledgerBackupSuffixes?.length) return { ok: false, diff: 'rotation policy missing' };
    const io = { stateRoot: ctx.universeRoot, policy };
    const now = new Date('2026-01-01T00:00:00Z');
    const input = { key: 'rotated', owner: 'TC', by: 'OP', detail: 'synthetic' };
    if (raise(io, input, now).outcome !== 'opened') return { ok: false, diff: 'could not open synthetic incident' };
    const before = readIncidents(io);
    const unchanged = readCases(io.stateRoot, policy.domain).map(c => ({ key: c.id, state: c.state, owner: c.owner, detectedAt: c.detectedAt, updatedAt: c.updatedAt, meta: c.meta, history: c.history }));
    if (JSON.stringify(before) !== JSON.stringify(unchanged)) return { ok: false, diff: 'current-only result changed' };
    const path = join(ctx.universeRoot, 'cases', `${policy.domain}.jsonl`);
    renameSync(path, path + policy.ledgerBackupSuffixes[0]);
    writeFileSync(path, '');
    const recovered = readIncidents(io);
    ctx.recorder.event('incident-rotation', { before, recovered });
    if (JSON.stringify(recovered) !== JSON.stringify(before)) return { ok: false, diff: 'rotated open incident missing or changed' };
    if (resolve(io, input.key, { by: 'TC', why: 'fixed' }, now)?.state !== 'resolved') return { ok: false, diff: 'rotated incident cannot be resolved' };
    const after = readIncidents(io);
    if (after.length !== 1 || after[0]?.state !== 'resolved') return { ok: false, diff: 'current resolution did not override backup' };
    return { ok: true };
  },
}];
