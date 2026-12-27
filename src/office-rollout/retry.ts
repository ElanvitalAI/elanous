import { join } from 'node:path';
import { policiesDir } from '../kit/ops-values/reader.js';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export const rolloutStages = ['install', 'doctor', 'code', 'first-screen'] as const;
export type RolloutStage = typeof rolloutStages[number];
export type StageReceipt = { state: 'started' | 'complete' | 'already-redeemed' | 'failed'; reason?: string };
export interface RolloutPC {
  handle: string;
  state: 'failed' | 'complete' | 'needs-human';
  retries: number;
  lastReason: string; // Safe reason key, never raw command output or a code.
  receipts: Partial<Record<RolloutStage, StageReceipt>>;
}
export interface RetryPolicy { maxRetriesPerPC: number }
export function loadRetryPolicy(): RetryPolicy {
  const raw = parse(readFileSync(join(policiesDir(), 'office-rollout-retry.yaml'), 'utf8'));
  const limit = raw?.retry?.maxRetriesPerPC;
  const ceiling = raw?.retry?.maxAllowed;
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(ceiling) || ceiling < 0) throw Error('invalid retry policy');
  return { maxRetriesPerPC: Math.max(0, Math.min(ceiling, limit)) };
}
export interface RetryCard { kind: 'needs-human'; pcHandle: string; reason: string }
export interface RetryResult { refused: boolean; retried: number; cards: RetryCard[] }
/** OFFICE-ELANOUS-ROLLOUT adapter seam; no second runner or receipt database.
 * withIdleRun must atomically exclude both initial runs and retries across processes,
 * read fresh org-scoped receipts under that claim, and release only after work settles.
 * Reclaiming a dead owner is the rollout store's job, never a timeout in this entry.
 * save must durably commit before resolving. All strings crossing this port are handles/reason keys.
 */
export interface RolloutRetryPort {
  withIdleRun<T>(rolloutHandle: string, work: (pcs: RolloutPC[]) => Promise<T>): Promise<{ value: T } | { busy: true }>;
  save(pc: RolloutPC): Promise<void>;
  /** Existing runner executes only these stages, sequentially, stops on failure,
   * and awaits receipt persistence before proceeding. It probes partial installs and
   * treats redeemed codes as receipts, without passing codes through this API.
   * A rejection after a successfully persisted failed receipt is a reported stage failure;
   * all other rejections (including receipt/save failures) propagate to the caller. */
  resume(pcHandle: string, stages: readonly RolloutStage[], receipt: (stage: RolloutStage, value: StageReceipt) => Promise<void>): Promise<void>;
  observe(event: string, data: Record<string, unknown>): void;
}
const completed = (stage: RolloutStage, receipt?: StageReceipt) =>
  receipt?.state === 'complete' || (stage === 'code' && receipt?.state === 'already-redeemed');

export async function retryOfficeRollout(rolloutHandle: string, port: RolloutRetryPort): Promise<RetryResult> {
  const policy = loadRetryPolicy();
  const result = await port.withIdleRun(rolloutHandle, async pcs => {
    const cards: RetryCard[] = [];
    let retried = 0;
    for (const pc of pcs) {
      if (pc.state === 'needs-human') {
        cards.push({ kind: 'needs-human', pcHandle: pc.handle, reason: pc.lastReason });
        continue;
      }
      if (pc.state !== 'failed') continue;
      const stages = rolloutStages.filter(stage => !completed(stage, pc.receipts[stage]));
      if (!stages.length) { pc.state = 'complete'; await port.save(pc); continue; }
      const handoff = async () => {
        pc.state = 'needs-human';
        await port.save(pc);
        cards.push({ kind: 'needs-human', pcHandle: pc.handle, reason: pc.lastReason });
        port.observe('office.rollout.retry.exhausted', { pcHandle: pc.handle, reason: pc.lastReason });
      };
      if (!Number.isSafeInteger(pc.retries) || pc.retries < 0 || pc.retries >= policy.maxRetriesPerPC) {
        await handoff(); continue;
      }
      pc.retries++;
      await port.save(pc); // Reserve budget durably before dispatch, including crashes.
      retried++;
      port.observe('office.rollout.retry.started', { pcHandle: pc.handle, stages, attempt: pc.retries });
      let failedReceiptSaved = false;
      try {
        await port.resume(pc.handle, stages, async (stage, receipt) => {
          failedReceiptSaved = false;
          if (!stages.includes(stage)) throw Error('unexpected stage receipt');
          pc.receipts[stage] = receipt;
          if (receipt.state === 'failed') pc.lastReason = receipt.reason ?? 'stage-failed';
          await port.save(pc);
          failedReceiptSaved = receipt.state === 'failed';
        });
      } catch (error) {
        if (!failedReceiptSaved) throw error;
        port.observe('office.rollout.retry.failed', { pcHandle: pc.handle, reason: pc.lastReason });
      }
      if (rolloutStages.every(stage => completed(stage, pc.receipts[stage]))) {
        pc.state = 'complete'; await port.save(pc);
      } else if (pc.retries >= policy.maxRetriesPerPC) await handoff();
    }
    return { refused: false, retried, cards };
  });
  if ('busy' in result) {
    port.observe('office.rollout.retry.refused', { reason: 'run-live' });
    return { refused: true, retried: 0, cards: [] };
  }
  return result.value;
}
