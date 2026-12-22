import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { OutputCardStatus } from './output-card-types.js';

export const OFFICE_FANOUT_JOB = 'office-fanout' as const;
export interface OfficePC { id: string; tags: readonly string[] }
export interface OfficeStep { layer: 'ps' | 'com' | 'cim' | 'screen'; task: string }
export interface OfficeJob { kind: typeof OFFICE_FANOUT_JOB; targetTags: string[]; task: string }
export interface OfficeResult { status: OutputCardStatus; reason: string; screenshots?: readonly string[] }
export interface OfficeReceipt {
  kind: typeof OFFICE_FANOUT_JOB;
  status: OutputCardStatus;
  success: string[];
  failures: { pc: string; status: OutputCardStatus; reason: string }[];
  screenshots: { pc: string; ref: string }[];
}
export interface OfficePolicy { throttleLimit: number; maxTargets: number; maxSteps: number }
export function officePolicy(): OfficePolicy {
  const raw = parse(readFileSync(join(policiesDir(), 'office-fanout.yaml'), 'utf8'));
  const result = {} as OfficePolicy;
  for (const key of ['throttleLimit', 'maxTargets', 'maxSteps'] as const) {
    if (!Number.isSafeInteger(raw?.[key]) || !Number.isSafeInteger(raw?.limits?.[key]) || raw.limits[key] < 1)
      throw Error('Invalid office fan-out policy');
    result[key] = Math.max(1, Math.min(raw[key], raw.limits[key]));
  }
  return result;
}
/** Host-owned ports; no credentials, transport endpoints or execution policy from task text.
 * Sub-captain owns JEA / HTTPS or Kerberos and doctor-installed PS7 / PS5.1 fallback.
 * Remote act must retain the per-command Skydive supervisor and stop latch.
 */
export interface OfficeHost {
  ledger(): Promise<readonly OfficePC[]>;
  plan(task: string): Promise<readonly OfficeStep[]>;
  subCaptain(pc: OfficePC, step: OfficeStep, options: { throttleLimit: number; signal: AbortSignal }): Promise<OfficeResult>;
  screenAdmission(pc: OfficePC): Promise<'allow' | 'stopped' | 'needs-human'>;
  remoteAct(pc: OfficePC, step: OfficeStep, signal: AbortSignal): Promise<OfficeResult>;
  stopped(): boolean;
  /** Persist the sole summary receipt and deliver its summary card; never stream per-PC activity. */
  publish(receipt: OfficeReceipt, card: { title: string; result: string }): Promise<void>;
}

/** Real job entry point. Observe: receipt; judge: explicit step outcomes and admission;
 * recover: retain per-PC failure reasons for targeted retry / human handoff, never retry side effects blindly.
 * Unlanded transports are required host ports, not successful stubs. No process is spawned here.
 */
export async function runOfficeJob(job: OfficeJob, host: OfficeHost, signal = new AbortController().signal) {
  const policy = officePolicy();
  if (job.kind !== OFFICE_FANOUT_JOB || typeof job.task !== 'string' || !job.task.trim() ||
      !Array.isArray(job.targetTags) || !job.targetTags.length ||
      job.targetTags.some(t => typeof t !== 'string' || !t.trim())) throw Error('Task and ledger tags are required');
  // Snapshot caller input and ledger before any side effects.
  const tags = [...new Set(job.targetTags)];
  const task = job.task;
  const ledger = structuredClone(await host.ledger());
  if (tags.some(tag => !ledger.some(pc => pc.tags.includes(tag)))) throw Error('Unknown target tag');
  const targets = ledger.filter(pc => tags.some(tag => pc.tags.includes(tag)));
  if (!targets.length || targets.length > policy.maxTargets || new Set(targets.map(pc => pc.id)).size !== targets.length)
    throw Error('Invalid office target set');
  const plan = structuredClone(await host.plan(task));
  if (!plan.length || plan.length > policy.maxSteps || plan.some(s =>
    !['ps', 'com', 'cim', 'screen'].includes(s.layer) || typeof s.task !== 'string' || !s.task.trim()))
    throw Error('Invalid office plan');
  // Preserve dependencies: reject an API step after screen work instead of silently reordering a plan.
  const firstScreen = plan.findIndex(s => s.layer === 'screen');
  if (plan[0]!.layer === 'screen' || (firstScreen >= 0 && plan.slice(firstScreen).some(s => s.layer !== 'screen')))
    throw Error('Office plans require API steps first');
  const rows: { pc: string; result: OfficeResult; screenshots: string[] }[] = new Array(targets.length);
  let next = 0;
  const stopped = () => signal.aborted || host.stopped();
  async function worker() {
    while (next < targets.length) {
      const index = next++;
      const pc = targets[index]!;
      const screenshots: string[] = [];
      let result: OfficeResult = { status: 'done', reason: 'Completed' };
      try {
        for (const step of plan) {
          if (stopped()) { result = { status: 'needs-human', reason: 'Office job stopped' }; break; }
          if (step.layer === 'screen') {
            const admission = await host.screenAdmission(pc);
            if (admission !== 'allow' || stopped()) {
              result = { status: 'needs-human', reason: admission === 'needs-human'
                ? 'UAC or secure desktop requires a person' : 'Screen action stopped' };
              break;
            }
            result = await host.remoteAct(pc, step, signal);
          } else {
            result = await host.subCaptain(pc, step, { throttleLimit: policy.throttleLimit, signal });
          }
          if (!result || !['done', 'failed', 'needs-human'].includes(result.status) || typeof result.reason !== 'string')
            throw Error('Invalid adapter result');
          screenshots.push(...(result.screenshots ?? []));
          if (result.status !== 'done') break;
        }
      } catch (error) {
        result = { status: 'failed', reason: error instanceof Error ? error.message : 'Adapter failed' };
      }
      rows[index] = { pc: pc.id, result, screenshots };
    }
  }
  await Promise.all(Array.from({ length: Math.min(policy.throttleLimit, targets.length) }, worker));
  const failures = rows.filter(r => r.result.status !== 'done').map(r => ({ pc: r.pc, status: r.result.status, reason: r.result.reason }));
  const receipt: OfficeReceipt = {
    kind: OFFICE_FANOUT_JOB,
    status: failures.some(r => r.status === 'needs-human') ? 'needs-human' : failures.length ? 'failed' : 'done',
    success: rows.filter(r => r.result.status === 'done').map(r => r.pc), failures,
    screenshots: rows.flatMap(r => r.screenshots.map(ref => ({ pc: r.pc, ref }))),
  };
  await host.publish(receipt, {
    title: 'Office fan-out',
    result: `${receipt.success.length}/${targets.length} PCs completed. Success: ${receipt.success.join(', ') || 'none'}.` +
      (failures.length ? ` Attention: ${failures.map(r => `${r.pc}: ${r.reason}`).join('; ')}.` : ''),
  });
  return receipt;
}
