import { randomUUID } from 'node:crypto';
import { debug } from '../debug/log.js';
import { helpdeskStore, type HelpdeskRecipe } from './recipe.js';

export interface OfficeJobResult {
  status: 'done' | 'needs-human' | 'failed';
  finding?: string; cim?: boolean; eventLog?: boolean;
  observed?: string; captureHandle?: string;
}
/** Stub port for OFFICE-FANOUT-JOB. Its adapter owns HTTPS/Kerberos + JEA, target
 * authorization, supervisor verdict per input, stop latch and secure-desktop detection.
 * Only allowlisted operations and opaque target handles cross this port; never PS text.
 */
export interface OfficeJobPort {
  run(targetHandle: string, step: HelpdeskRecipe['steps'][number], signal: AbortSignal): Promise<OfficeJobResult>;
}
export interface HelpdeskDeps {
  root: string; signingKey?: string; job?: OfficeJobPort; signal?: AbortSignal;
}
const normalize = (s: string) => s.normalize('NFKC').trim().toLocaleLowerCase();
export async function runHelpdesk(request: { symptom: string; targetHandle: string }, deps: HelpdeskDeps) {
  const store = helpdeskStore(deps.root, deps.signingKey);
  const receipt = { runId: randomUUID(), status: 'diagnosis' as 'diagnosis' | 'paused' | 'needs-repair' | 'done',
    card: 'diagnosis' as 'diagnosis' | 'needs-human' | null, reason: 'unknown-symptom',
    recipe: null as string | null, rows: [] as { phase: string; layer: string; status: string; captureHandle?: string }[] };
  const finish = () => {
    store.receipt(receipt);
    debug.log('office.helpdesk', 'receipt', { runId: receipt.runId, status: receipt.status, reason: receipt.reason });
    return receipt;
  };
  if (!request || typeof request.symptom !== 'string' || !request.symptom.trim()
    || typeof request.targetHandle !== 'string' || !/^handle:[\w-]+$/.test(request.targetHandle)) {
    receipt.reason = 'invalid-request'; return finish();
  }
  const matches = store.recipes().filter(r => r.symptoms.some(s => normalize(s) === normalize(request.symptom)));
  if (matches.length !== 1) { receipt.reason = matches.length ? 'ambiguous-symptom' : 'unknown-symptom'; return finish(); }
  const recipe = matches[0]!;
  receipt.recipe = recipe.name;
  if (!deps.job) {
    Object.assign(receipt, { status: 'paused', card: 'needs-human', reason: 'needs-OFFICE-FANOUT-JOB' });
    return finish();
  }
  const signal = deps.signal ?? new AbortController().signal;
  try {
    for (const step of recipe.steps) {
      signal.throwIfAborted();
      const result = await deps.job.run(request.targetHandle, step, signal);
      const row: (typeof receipt.rows)[number] = { phase: step.phase, layer: step.layer, status: result.status, ...(result.captureHandle && /^handle:[\w-]+$/.test(result.captureHandle) ? { captureHandle: result.captureHandle } : {}) };
      receipt.rows.push(row);
      if (signal.aborted || result.status === 'needs-human') {
        Object.assign(receipt, { status: 'paused', card: 'needs-human', reason: signal.aborted ? 'stopped' : 'elevation-or-secure-desktop' });
        return finish();
      }
      if (result.status !== 'done') {
        Object.assign(receipt, { status: 'needs-repair', reason: 'step-failed' }); return finish();
      }
      if (step.phase === 'diagnose' && (!result.cim || !result.eventLog || result.finding !== step.finding)) {
        receipt.reason = 'diagnosis-not-confirmed'; return finish();
      }
      if (step.phase === 'confirm' && (result.observed !== step.expected || !row.captureHandle)) {
        row.status = 'needs-repair';
        Object.assign(receipt, { status: 'needs-repair', reason: 'screen-mismatch' }); return finish();
      }
    }
    Object.assign(receipt, { status: 'done', card: null, reason: 'confirmed' });
  } catch {
    Object.assign(receipt, { status: 'paused', card: 'needs-human', reason: signal.aborted ? 'stopped' : 'office-job-unavailable' });
  }
  return finish();
}
