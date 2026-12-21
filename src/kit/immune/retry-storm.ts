import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { loadMemoryPolicy, readMemory, recall, recordMemory, reinforce, rememberTreatment } from './memory-ledger.js';
import { checkTreatment } from './treg.js';
import { signatureKey, type AntigenSignature, type Treatment } from './types.js';
import { RETRY_STORM_ANTIGEN } from '../../loops/trigger-tick-immune.js';
import type { FireRow, TriggerRow } from '../../loops/trigger-registry.js';


type Post = (key: string, to: string, body: string, kind: string) => string | number | null | false;
type Sample = Pick<TriggerRow, 'graphId' | 'owner'> & { fires: FireRow[] };

interface RetryPolicy {
  antigens: Array<{ id: string; owner: string; first_aid: Omit<Treatment, 'target'>;
    retry_storm: { consecutive_windows: number; treatment_window_min: number; escalate: string; fallback: string } }>;
}

function settings() {
  const policy = parse(readFileSync(new URL('../../../graphs/policies/immune.yaml', import.meta.url), 'utf8')) as RetryPolicy;
  const row = policy.antigens.find(a => a.id === RETRY_STORM_ANTIGEN);
  if (!row?.retry_storm) throw Error('Missing retry storm policy');
  const cfg = row.retry_storm;
  if (row.owner !== 'RUN-DOCTOR' || row.first_aid.action !== 'owner-signal' || row.first_aid.grade !== 'signal-only'
    || !Number.isSafeInteger(cfg.consecutive_windows) || !Number.isSafeInteger(cfg.treatment_window_min)
    || !cfg.escalate || !cfg.fallback) throw Error('Invalid retry storm policy');
  return { policy, aid: row.first_aid, doctor: row.owner, cfg,
    count: Math.max(2, cfg.consecutive_windows), windowMs: Math.max(1, cfg.treatment_window_min) * 60_000 };
}

export interface StormResult {
  graphId: string;
  doctor: string;
  outcome: string;
  memory: string;
  grade: string;
}

/** Only repeated failed launches qualify. Admission deferrals never spend a retry attempt. */
export function patrolRetryStorms(root: string, now: Date, rows: readonly TriggerRow[],
  fires: (id: string, limit: number) => FireRow[], post: Post): StormResult[] {
  const waiting = rows.filter(r => r.stage === 'live' && r.lastStatus === 'retry-wait');
  if (!waiting.length) return [];
  const { policy, aid, doctor, cfg, count, windowMs } = settings();
  const storms: Sample[] = [];
  for (const { graphId, owner } of waiting) {
    const recent = fires(graphId, count);
    if (recent.length === count && recent.every(f => f.stage === 'live' && f.attempt > 0 &&
      (f.status === 'retry-wait' || f.status === 'exception') && f.error?.trim() &&
      !f.error.startsWith('deferred:') && f.error === recent[0]!.error)) storms.push({ graphId, owner, fires: recent });
  }
  if (!storms.length) return [];
  const rowsInMemory = readMemory(root);
  const memoryPolicy = loadMemoryPolicy();
  const at = now.toISOString();
  let attempts = 0;
  return storms.map(({ graphId, owner, fires }) => {
    const signature: AntigenSignature = { zone: 'loop', antigen: RETRY_STORM_ANTIGEN, cause: 'same-failure-streak', target: graphId };
    const key = signatureKey(signature);
    const eventId = JSON.stringify([key, graphId, fires[0]!.window]);
    const treatment: Treatment = { ...aid, target: graphId };
    const memory = recall(signature, rowsInMemory, memoryPolicy, now.getTime());
    // Even a verified auto memory cannot widen the catalogue's signal-only authority.
    const result = (outcome: string): StormResult => ({ graphId, doctor, outcome, memory: memory.kind,
      grade: memory.kind === 'hit' ? memory.row.body.grade : treatment.grade });
    if (rowsInMemory.some(r => r.key === key && r.body.eventId === eventId)) return result('duplicate');
    const priorInWindow = rowsInMemory.flatMap(r => {
      const age = now.getTime() - Date.parse(r.at);
      const t = r.body.treatment as Treatment | undefined;
      return r.key === key && age >= 0 && age < windowMs && t && ['success', 'failure'].includes(String(r.body.result)) ? [t] : [];
    });
    const verdict = checkTreatment(treatment, { policy, owner: doctor, target: { id: graphId, classes: [] },
      action: { id: treatment.action, destructive: false }, priorInWindow, priorInTick: attempts });
    if (!verdict.allow) return result(verdict.reason);
    const reason = `${graphId} repeated the same failure across ${count} windows. Inspect trigger window ${fires[0]!.window} before retrying.`;
    const send = (to: string, body: string, suffix = '') => {
      try { return post(eventId + suffix, to, body, 'info'); } catch { return false; }
    };
    const receipt = send(owner, reason);
    if (receipt === null) return result('duplicate');
    attempts++;
    if (!receipt) {
      const body = `Could not notify ${owner}. ${reason}`;
      const up = owner === cfg.escalate || owner === 'GUARDIAN' ? cfg.fallback : cfg.escalate;
      let handoff = send(up, body, ':handoff');
      if ((handoff === false || handoff === 0) && up !== cfg.fallback) handoff = send(cfg.fallback, body, ':fallback');
      const failure = reinforce(key, { at, eventId, result: 'failure' }, treatment);
      const failed = handoff === false || handoff === 0;
      if (failed) failure.body.eventId = eventId + ':failed:' + at;
      recordMemory(failure, root);
      return result(failed ? 'handoff failed' : 'escalated');
    }
    const row = rememberTreatment({ signature, treatment, reason }, { at, eventId, result: 'success' });
    recordMemory({ ...row, body: { ...row.body, receipt, detectedAt: at, memory: memory.kind } }, root);
    return result('signalled');
  });
}
