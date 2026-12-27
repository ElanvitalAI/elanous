// Observation: immutable run snapshots join plan, act attempts and verification receipts.
// Basis: L0/L1 bodies receive data only; an OS-matched L3 worker owns each supervised input.
// Recovery: offline retains the plan; confirmed non-application retries once; ambiguity stops.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import type { ComputerUseSupervisor } from '../graph-runner/capability-providers/computer-use-supervisor.js';
import { bindRecipeBridge } from '../tool-runtime/desktop-browser-runtimes.js';

/** Replay a product-recorded recipe through the selected desktop's authenticated door. */
export async function replaySkydiveBrowserRecipe(input: { runId: string; recipe: string; spaceMember?: string; instance?: string }) {
  const send = bindRecipeBridge(input.instance);
  return send('desktop_browser_recipe', { runId: input.runId, recipe: input.recipe,
    ...(input.spaceMember && { spaceMember: input.spaceMember }), skydive: true });
}

export type DesktopOS = 'windows' | 'macos';
export type Step =
  | { id: string; isolation: 'L0'; body: 'subagent'; kind: 'plan'; task: string }
  | { id: string; isolation: 'L3'; body: 'device-act'; kind: 'act'; os: DesktopOS; line: string }
  | { id: string; isolation: 'L1'; body: 'subagent'; kind: 'verify'; act: string };
export type ActReceipt = { status: 'applied' | 'not-applied' | 'unknown'; screenshot: string; detail: string };
export interface LightBodies {
  plan(input: { task: string; isolation: 'L0'; deviceBudget: 0 }): Promise<readonly string[]>;
  verify(input: { task: string; action: Step; step: Step; receipt: ActReceipt; isolation: 'L1'; deviceBudget: 0 }): Promise<boolean>;
}
export interface DeviceWorker {
  id: string;
  tags: readonly string[];
  isolation: 'L3';
  online: boolean;
  supervisor: Pick<ComputerUseSupervisor, 'preflight' | 'command' | 'deadline'>;
  /** Device-local adapter: execute the admitted command and capture a redacted screenshot receipt.
   * A transport error is unknown, never a claim that input was not applied. */
  execute(command: { cmd_id: string; line: string }, signal: AbortSignal): Promise<ActReceipt>;
}
export type RunOrigin = { kind: 'task' } | { kind: 'feature-verify'; pr: number; head: string };
export interface RunReceipt {
  schema: 'skydive-run@1'; id: string; origin: RunOrigin; plan: Step[];
  status: 'waiting' | 'running' | 'done' | 'needs-human';
  steps: { id: string; attempt: number; device?: string; evidence: unknown }[];
  card?: { kind: 'needs-human'; id: string; reason: string };
}

function limits() {
  const p = parse(readFileSync(join(policiesDir(), 'skydive-lane.yaml'), 'utf8'));
  const clamp = (n: unknown, lo: number, hi: number) => {
    if (typeof n !== 'number' || !Number.isFinite(n)) throw Error('Invalid Skydive policy');
    return Math.max(lo, Math.min(hi, Math.floor(n)));
  };
  return { steps: clamp(p.max_steps, 1, 64), text: clamp(p.max_text, 1, 16384), retries: clamp(p.act_retries, 0, 1) };
}

/** Common submission door for user tasks and landed-UI verification jobs.
 * Capsule launch and W77 network transport are ports; this queue never pushes to a device.
 * A caller retains the run handle while workers are offline (process persistence is a separate adapter). */
export async function createSkydiveRun(input: { id: string; task: string; os: DesktopOS; origin?: RunOrigin }, light: LightBodies) {
  const p = limits();
  if (!input.id.trim() || !input.task.trim() || input.task.length > p.text
    || !['windows', 'macos'].includes(input.os)) throw Error('Invalid Skydive task');
  const task = structuredClone(input);
  const plan: Step[] = [{ id: 'plan', isolation: 'L0', body: 'subagent', kind: 'plan', task: task.task }];
  const lines = await light.plan({ task: task.task, isolation: 'L0', deviceBudget: 0 });
  if (!Array.isArray(lines) || !lines.length || lines.length > p.steps
    || lines.some(line => typeof line !== 'string' || !line.trim() || line.length > p.text)) throw Error('Invalid screen plan');
  for (const [n, line] of lines.entries()) {
    plan.push({ id: `act-${n}`, isolation: 'L3', body: 'device-act', kind: 'act', os: task.os, line });
    plan.push({ id: `verify-${n}`, isolation: 'L1', body: 'subagent', kind: 'verify', act: `act-${n}` });
  }
  const receipt: RunReceipt = { schema: 'skydive-run@1', id: task.id, origin: task.origin ?? { kind: 'task' }, plan,
    status: 'waiting', steps: [{ id: 'plan', attempt: 1, evidence: { count: lines.length } }] };
  const latch = new AbortController();
  let cursor = 1, attempt = 0, busy = false;
  let device: string | undefined;
  const snapshot = () => structuredClone(receipt);
  const stop = (reason = 'Stopped by user') => {
    receipt.status = 'needs-human';
    receipt.card ??= { kind: 'needs-human', id: `${task.id}:needs-human`, reason };
    latch.abort();
    return snapshot();
  };
  return {
    snapshot, stop,
    /** One outbound worker poll leases at most one input. Concurrent polls cannot duplicate it. */
    async pull(worker: DeviceWorker): Promise<RunReceipt> {
      if (busy || latch.signal.aborted || receipt.status === 'done') return snapshot();
      const step = plan[cursor];
      if (step?.kind !== 'act' || !worker.online || worker.isolation !== 'L3'
        || !worker.id.trim() || (device !== undefined && device !== worker.id)
        || !worker.tags.includes(`os:${step.os}`)) return snapshot();
      busy = true;
      receipt.status = 'running';
      const signal = AbortSignal.any([latch.signal, worker.supervisor.deadline]);
      try {
        const command = { cmd_id: `${task.id}:${step.id}:${++attempt}`, line: step.line };
        const verdict = worker.supervisor.preflight() ?? worker.supervisor.command(command, { signal, mode: 'drive' });
        if (verdict || signal.aborted) return stop(verdict?.reason ?? 'Device stopped');
        device = worker.id;
        let result: ActReceipt;
        try { result = await worker.execute(command, signal); }
        catch {
          receipt.steps.push({ id: step.id, attempt, device, evidence: { status: 'unknown' } });
          return stop('Device outcome unknown; inspect before resuming');
        }
        receipt.steps.push({ id: step.id, attempt, device: worker.id, evidence: structuredClone(result) });
        if (signal.aborted) return stop('Device stopped');
        if (result.status !== 'applied') {
          if (result.status === 'not-applied' && attempt <= p.retries) receipt.status = 'waiting';
          else return stop('Device act failed; inspect the receipt');
          return snapshot();
        }
        if (!result.screenshot?.trim()) return stop('Device screenshot missing');
        const verify = plan[cursor + 1]!;
        const ok = await light.verify({ task: task.task, action: structuredClone(step), step: structuredClone(verify), receipt: structuredClone(result), isolation: 'L1', deviceBudget: 0 });
        receipt.steps.push({ id: verify.id, attempt: 1, evidence: { ok } });
        if (signal.aborted || !ok) return stop('Screen verification requires attention');
        cursor += 2;
        attempt = 0;
        receipt.status = cursor === plan.length ? 'done' : 'waiting';
        return snapshot();
      } catch { return stop('Supervisor or verification unavailable'); }
      finally { busy = false; }
    },
  };
}
