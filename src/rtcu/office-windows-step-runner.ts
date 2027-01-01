// Observe: step transitions and a single upserted card per run, through host-owned storage ports.
// Judge: UAC/secure desktop always pauses; human replies require a fresh Windows readiness verdict.
// Recover: resume the same continuation once, or abort only the expired PC step.
import policy from '../../graphs/policies/office-needs-human.yaml';
import type { OutputCard, OutputRunRef } from './output-card-types.js';

export type HumanReason = 'elevation-required' | 'secure-desktop';
export type WindowsStepResult = { status: 'done' } | { status: 'needs-human'; reason: HumanReason };
export interface OfficeStep { ref: OutputRunRef; pc: string; step: string }
export interface OfficeHumanCard {
  id: string;
  runId: string;
  status: 'needs-human' | 'resolved';
  targets: { pc: string; step: string; reason: HumanReason; expiresAt: number; handoffId: string }[];
  // The one-thing card contract, using i18n keys rather than customer-specific product text.
  blocked: NonNullable<OutputCard['blocked']>;
}
export interface OfficeWindowsPorts {
  // OFFICE-FANOUT-JOB / WIN-PS-FANOUT-SUBCAPTAIN own execution, authenticated replies and storage.
  // The continuation must re-enter the supervisor and stop latch before every input.
  execute(step: OfficeStep): Promise<WindowsStepResult>;
  ready(step: OfficeStep): Promise<boolean>;
  resume(step: OfficeStep): Promise<WindowsStepResult>;
  abort(step: OfficeStep): void;
  upsertCard(card: OfficeHumanCard): void;
  transition(step: OfficeStep, status: string): void;
  translate?(key: string): string;
  now?(): number;
  schedule?(callback: () => void, ms: number): () => void;
}
type Pending = { step: OfficeStep; reason: HumanReason; expiresAt: number; handoffId: string; cancel: () => void; checking: boolean };

/** Production step entry port. One instance belongs to one run and one user/org scope. */
export function createOfficeWindowsStepRunner(runId: string, ports: OfficeWindowsPorts) {
  const bounds = policy.ttl_ms;
  const ttl = Math.min(bounds.max, Math.max(bounds.min, bounds.default));
  if (!Number.isSafeInteger(ttl) || ttl <= 0) throw new Error('Invalid office needs-human TTL');
  const text = ports.translate ?? ((key: string) => (policy.messages.en as Record<string, string>)[key]);
  const now = ports.now ?? Date.now;
  const schedule = ports.schedule ?? ((callback, ms) => {
    const timer = setTimeout(callback, ms);
    return () => clearTimeout(timer);
  });
  const pending = new Map<string, Pending>();
  const started = new Map<string, Promise<WindowsStepResult>>();
  const busy = new Set<string>();
  const key = (step: OfficeStep) => JSON.stringify([step.pc, step.step]);
  let hadCard = false;
  const card = () => {
    if (!hadCard && !pending.size) return;
    hadCard = true;
    ports.upsertCard({ id: `office-human:${runId}`, runId,
      status: pending.size ? 'needs-human' : 'resolved',
      targets: [...pending.values()].map(p => ({ pc: p.step.pc, step: p.step.step, reason: p.reason, expiresAt: p.expiresAt, handoffId: p.handoffId })),
      blocked: { what: text(policy.i18n.why), humanAction: text(policy.i18n.action) },
    });
  };
  const expire = (id: string, item: Pending) => {
    if (pending.get(id) !== item) return;
    pending.delete(id);
    item.cancel();
    try { ports.abort(item.step); }
    catch { ports.transition(item.step, 'failed:human-timeout-abort'); card(); return; }
    ports.transition(item.step, 'aborted:human-timeout');
    card();
  };
  const accept = (step: OfficeStep, result: WindowsStepResult) => {
    if (result.status === 'done') { ports.transition(step, 'done'); return; }
    const id = key(step);
    const item: Pending = { step, reason: result.reason, expiresAt: now() + ttl, handoffId: crypto.randomUUID(), cancel: () => {}, checking: false };
    pending.set(id, item);
    item.cancel = schedule(() => expire(id, item), ttl);
    ports.transition(step, `paused:${result.reason}`);
    card();
  };
  return {
    async run(step: OfficeStep) {
      if (step.ref.run !== runId) throw new Error('Office run mismatch');
      const id = key(step);
      const original = started.get(id);
      if (original) return original; // Duplicate deliveries observe the original outcome.
      // No later step may pass a pending UAC step on the same PC.
      if (busy.has(step.pc) || [...pending.values()].some(p => p.step.pc === step.pc)) throw new Error('PC awaits human action');
      busy.add(step.pc);
      const execution = Promise.resolve().then(async () => {
        try {
          ports.transition(step, 'running');
          const result = await ports.execute(step);
          accept(step, result);
          return result;
        } catch (error) { ports.transition(step, 'failed'); throw error; }
        finally { busy.delete(step.pc); }
      });
      started.set(id, execution);
      return execution;
    },
    /** Called only by the office job's authenticated reply handler; this is not Windows consent. */
    async humanActed(reply: { runId: string; pc: string; step: string; handoffId: string }) {
      if (reply.runId !== runId) return false;
      const id = key({ ...reply, ref: { run: runId, graph: '', node: '' } });
      const item = pending.get(id);
      if (!item || item.handoffId !== reply.handoffId || item.checking) return false;
      if (now() >= item.expiresAt) { expire(id, item); return false; }
      item.checking = true;
      let ready = false;
      try { ready = await ports.ready(item.step); }
      finally { item.checking = false; }
      if (pending.get(id) !== item) return false;
      if (now() >= item.expiresAt) { expire(id, item); return false; }
      if (!ready) return false;
      busy.add(item.step.pc);
      pending.delete(id); // Claim before awaiting; repeated replies cannot resume twice.
      item.cancel();
      ports.transition(item.step, 'resuming');
      try { accept(item.step, await ports.resume(item.step)); }
      catch (error) { ports.transition(item.step, 'failed'); throw error; }
      finally { busy.delete(item.step.pc); card(); }
      return true;
    },
  };
}
