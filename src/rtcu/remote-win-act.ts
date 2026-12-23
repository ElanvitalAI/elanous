import { createHash } from 'node:crypto';
import { mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/remote-win-act.yaml';
import { debug } from '../debug/log.js';
import {
  runLedgeredAction, NOT_STARTED, type ScreenLedger, type ScreenFrame, type RedactedFrame,
} from '../../apps/desktop/src/computer-use-ledger.js';

export interface RemoteActStep {
  run: string; id: string; member: string;
  intent: { window: string; element: string; action: string };
}
export interface RemoteActReceipt {
  run: string; id: string; member: string;
  status: 'done' | 'waiting' | 'needs-human';
  attempts: number; reason: string; screenshot?: RedactedFrame;
}
/** Installed on the member, never a caller-supplied supervisor/stop flag.
 * The broker must bind the exact intent and atomically check signal before input.
 * NOT_STARTED means no input was delivered; throwing is an uncertain delivery.
 */
export interface WindowsActBroker {
  secureDesktop(): Promise<boolean>;
  capture(): Promise<ScreenFrame>;
  verdict(step: RemoteActStep): Promise<'allow' | 'block' | 'needs-human'>;
  input(step: RemoteActStep, signal: AbortSignal): Promise<'done' | typeof NOT_STARTED>;
}
const retries = Number.isFinite(policy.retry_once)
  ? Math.max(0, Math.min(1, Math.floor(policy.retry_once))) : 0;

/** One session per member. Transport adapters must authenticate the peer and own session lifetime.
 * W77/W78 attach their pull-worker/JEA delivery here; no unrestricted remote shell is exposed.
 * Duplicate delivery is coalesced in-session; a restart requires operator reconciliation.
 */
export function createWindowsActReceiver(member: string, ledger: ScreenLedger, broker: WindowsActBroker) {
  const seen = new Map<string, { intent: string; result: Promise<RemoteActReceipt> }>();
  let tail: Promise<unknown> = Promise.resolve();
  const receipt = (step: RemoteActStep, status: RemoteActReceipt['status'], attempts: number, reason: string,
    screenshot?: RedactedFrame): RemoteActReceipt => {
    debug.log('rtcu.remote-act', 'receipt', { run: step.run, step: step.id, member, status, attempts, reason });
    return { run: step.run, id: step.id, member, status, attempts, reason, ...(screenshot ? { screenshot } : {}) };
  };
  async function execute(step: RemoteActStep): Promise<RemoteActReceipt> {
    let attempts = 0;
    try {
      for (;;) {
        if (!ledger.canWrite()) return receipt(step, 'needs-human', attempts, 'Stop latch or ledger unavailable');
        if (await broker.secureDesktop()) return receipt(step, 'needs-human', attempts, 'Secure desktop requires a person');
        const frame = await broker.capture();
        const verdict = await broker.verdict(step);
        if (verdict !== 'allow') return receipt(step, 'needs-human', attempts, 'Supervisor did not allow input');
        // Recheck after asynchronous capture/verdict: stop and desktop can change while awaiting them.
        if (await broker.secureDesktop()) return receipt(step, 'needs-human', attempts, 'Secure desktop requires a person');
        if (!ledger.canWrite()) return receipt(step, 'needs-human', attempts, 'Stop latch or ledger unavailable');
        const result = await runLedgeredAction(ledger, {
          frame, line: step.intent.action, reason: `Remote act ${step.run}/${step.id}`,
        }, async (_redacted, signal) => {
          if (signal.aborted) return NOT_STARTED;
          attempts++;
          return broker.input(step, signal);
        });
        if (result.acted && result.outcome.status === 'applied') {
          const screenshot = ledger.redact(await broker.capture());
          if (screenshot.blocked || ledger.signal.aborted) return receipt(step, 'needs-human', attempts, 'Post-input capture blocked or stopped');
          return receipt(step, 'done', attempts, 'Input applied and recorded', screenshot);
        }
        if (result.acted && result.outcome.retry && attempts <= retries) continue;
        return receipt(step, 'needs-human', attempts, result.acted ? result.outcome.status : result.reason);
      }
    } catch {
      // A capture/transport error must never replay an input whose outcome is unknown.
      ledger.stop('remote-act-failed');
      return receipt(step, 'needs-human', attempts, 'Member execution failed; inspect the local ledger');
    }
  }
  return (request: RemoteActStep): Promise<RemoteActReceipt> => {
    // Snapshot the wire value before queueing; later caller mutation cannot change the approved intent.
    const step = structuredClone(request);
    if (step.member !== member || ![step.run, step.id, step.intent?.window, step.intent?.element, step.intent?.action]
      .every(v => typeof v === 'string' && v.trim())) {
      return Promise.resolve(receipt(step, 'needs-human', 0, 'Invalid member or intent'));
    }
    const key = JSON.stringify([step.run, step.id]);
    const intent = JSON.stringify([step.intent.window, step.intent.element, step.intent.action]);
    const prior = seen.get(key);
    if (prior) return prior.intent === intent ? prior.result
      : Promise.resolve(receipt(step, 'needs-human', 0, 'Step identity reused with another intent'));
    const result = tail.then(() => execute(step));
    seen.set(key, { intent, result });
    tail = result;
    return result;
  };
}

export interface WindowsActTransport {
  /** Resolve online/Windows membership from world facts. Missing/offline means wait, never local fallback. */
  ready(member: string): Promise<boolean>;
  /** Authenticated JEA or device pull-worker adapter; route to createWindowsActReceiver on that member.
   * Must settle on its transport deadline. Unknown delivery must reject, never silently redispatch.
   */
  send(step: RemoteActStep): Promise<RemoteActReceipt>;
}
/** journalDir must be an existing durable directory shared by all dispatchers for this run.
 * A remaining run marker means delivery may have occurred: a person must inspect the member
 * ledger and reconcile the run before removing it. Never clear markers automatically on restart.
 */
export async function runRemoteWindowsActs(run: string, steps: readonly RemoteActStep[], transport: WindowsActTransport, journalDir: string) {
  const receipts: RemoteActReceipt[] = [];
  for (const step of steps) {
    let row: RemoteActReceipt = { run, id: step.id, member: step.member, status: 'needs-human', attempts: 0, reason: 'Invalid run identity' };
    try {
      if (step.run === run) {
        if (!await transport.ready(step.member)) row = { ...row, status: 'waiting', reason: 'Member offline; resume when ready' };
        else {
          // Exclusive creation fences concurrent dispatchers and survives process restart.
          const marker = join(journalDir, createHash('sha256').update(run).digest('hex'));
          mkdirSync(marker);
          const reply = await transport.send(step);
          row = reply.run === run && reply.id === step.id && reply.member === step.member
            && ['done', 'waiting', 'needs-human'].includes(reply.status)
            && Number.isInteger(reply.attempts) && reply.attempts >= 0 && reply.attempts <= retries + 1
            && (reply.status !== 'done' || !!reply.screenshot)
            ? reply : { ...row, reason: 'Member receipt mismatch or missing screenshot' };
          if (row.status === 'done') rmdirSync(marker);
        }
      }
    } catch { row = { ...row, reason: 'Delivery uncertain; reconcile member ledger before retry' }; }
    receipts.push(row);
    // Preserve step order: a dependent step must not overtake a waiting/failed step.
    if (row.status !== 'done') break;
  }
  return { run, status: receipts.find(r => r.status !== 'done')?.status ?? 'done', receipts };
}
