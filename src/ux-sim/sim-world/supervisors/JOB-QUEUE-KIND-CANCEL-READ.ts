import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cancel, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { liveDispatch, loadCapacityPolicy, loadJobKinds, readCapRows, recordCapacityDecision } from '../../../kit/gate-desk/live.js';
import type { RequestRow } from '../../../kit/gate-desk/capacity.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'queue-observation');
  let now = Date.now();
  const store = fileDeskStore(deskRoot(root), () => now);
  const kinds = loadJobKinds();
  for (let i = 0; i < 11; i++) {
    const job = submit(store, kinds, { kind: 'pr-facts', by: 'JUDGE-BUTLER', params: { pr: String(i + 1), head: 'head', old: 'old', policy: 'policy' } }, now).job;
    if (i < 8) cancel(store, job.key, now, undefined, { by: 'gate-desk', why: 'synthetic supersession' });
    now++;
  }
  for (let i = 0; i < 9; i++) {
    const job = submit(store, kinds, { kind: 'land-facts', by: 'TRAIN', params: { pr: String(i + 1), head: 'head', fp: 'fp' } }, now).job;
    cancel(store, job.key, now, undefined, { by: 'gate-desk', why: 'fixture' });
    now++;
  }
  const capacityPath = join(deskRoot(root), 'capacity.jsonl');
  for (let i = 0; i < 3; i++) {
    const at = new Date(now++).toISOString();
    const request: RequestRow = { v: 1, id: `request-${i}`, type: 'request', at, by: 'GATE-DESK', why: 'fixture',
      kind: 'scale-up', lane: 'test-run', slots: 1, ttlMin: 10, expiresAt: new Date(now + 600_000).toISOString(),
      reason: { queued: 1, oldestAgeMin: 1, estMin: 1, targetMin: 1, running: 0, room: 0, needSlots: 1 } };
    appendFileSync(capacityPath, `${JSON.stringify(request)}\n`);
    recordCapacityDecision(root, { rows: readCapRows(capacityPath), policy: loadCapacityPolicy(), nowMs: now,
      candidates: [], failures: [], leases: [], spend: { estKrw: 0, capKrw: null, usdKrw: null }, planCapSlots: null },
    { requestLease: () => { throw new Error('unexpected lease'); }, releaseLease: () => { throw new Error('unexpected release'); }, card: () => { throw new Error('unexpected card'); } });
  }
  liveDispatch(root, now, { room: () => [], launch: () => null });
  liveDispatch(root, ++now, { room: () => [], launch: () => null });
  const policy = loadIncidentPolicy().policy;
  if (!policy) return { ok: false, diff: 'incident policy unavailable' };
  const cases = readIncidents({ stateRoot: root, policy });
  let snapshot: { status: string; distribution: { kind: Record<string, number>; by: Record<string, number>; status: Record<string, number> }; rates: Record<string, { samples: number; cancelled: number; rate: number | null }> };
  try { snapshot = JSON.parse(readFileSync(join(deskRoot(root), 'queue-observation.json'), 'utf8')); } catch { return { ok: false, diff: 'queue observation missing' }; }
  const incident = cases.find(row => row.key === 'job-queue-cancel:pr-facts:JUDGE-BUTLER');
  if (!incident || incident.owner !== 'JUDGE-BUTLER') return { ok: false, reason: 'cancellation incident missing', diff: JSON.stringify({ snapshot, cases }) };
  const refusal = cases.filter(row => row.key.startsWith('job-queue-refused:'));
  if (snapshot.status !== 'measured' || snapshot.distribution.kind['pr-facts'] !== 11 || snapshot.distribution.by['JUDGE-BUTLER'] !== 11 ||
      snapshot.distribution.status.cancelled !== 17 || snapshot.rates['pr-facts']?.cancelled !== 8 ||
      snapshot.rates['pr-facts']?.samples !== 11 || snapshot.rates['land-facts']?.rate !== null ||
      refusal.length !== 1 || refusal[0]?.owner !== 'GATE-DESK') return { ok: false, diff: JSON.stringify({ snapshot, refusal }) };
  ctx.recorder.event('queue-observation', { snapshot, incident: incident.key });
  return { ok: true };
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'JOB-QUEUE-KIND-CANCEL-READ', title: 'Job queue cancellation distribution and incident', run }];
