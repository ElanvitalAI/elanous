import type { CliWorkerSession, CliWorkerSource } from '../agent-mission/cli-worker-session.js';
import type { MessageEnvelope, WorkerState } from '../worker/contract.js';
import type { ElsCore } from './core.js';
import type { PaneState } from './space.js';
import type { UnifiedWorker, UnifiedWorkerRegistry, WorkerCompletionOutcome } from './worker-registry.js';

export type CliDeliverOp = 'send' | 'steer';
export type CliDeliverReceipt =
  | { readonly ok: true; readonly op: CliDeliverOp; readonly envelopeId: string; readonly pane: string }
  | { readonly ok: false; readonly op: CliDeliverOp; readonly envelopeId: string; readonly code: 'not-addressed' | 'duplicate' | 'terminal' | 'transport' };
export interface CliWorkerTab {
  readonly pane: string;
  readonly worker: UnifiedWorker;
  state(): WorkerState;
  deliver(op: CliDeliverOp, envelope: MessageEnvelope): Promise<CliDeliverReceipt>;
  answer(allow: boolean): Promise<void>;
  stop(reason?: string): boolean;
}
/** The default ELS server's one door for a structured CLI worker (startElsServer → openCliWorker). */
export type OpenCliWorker = (options: {
  ws: string; cwd: string; title: string; owner: string; host?: string | null;
} & CliWorkerSource) => Promise<CliWorkerTab>;
export function workerStateToPane(state: WorkerState): PaneState {
  switch (state) {
    case 'needs-approval': return 'blocked';
    case 'done': return 'done';
    case 'failed': return 'exited';
    case 'idle': return 'idle';
    case 'working': case 'stalled': return 'working';
  }
}

export interface CliWorkerTabBinding {
  core: Pick<ElsCore, 'openVirtual' | 'patchVirtual' | 'closeVirtual'>;
  registry: UnifiedWorkerRegistry;
  session: CliWorkerSession;
  ws: string; cwd: string; title: string; host?: string | null;
  owner: string;
}

// Keep the live tab handle for retrying callers, including after the session stops.
const bindings = new WeakMap<CliWorkerSession, {
  owner: string;
  registry: UnifiedWorkerRegistry;
  tab: Promise<CliWorkerTab>;
}>();

/** Bind one CLI session to one owner and one registry identity for its lifetime. */
export async function openCliWorkerTab(opts: CliWorkerTabBinding): Promise<CliWorkerTab> {
  if (typeof opts.owner !== 'string' || !opts.owner.trim()) throw new Error('CLI worker owner is required');
  const existing = bindings.get(opts.session);
  if (existing) {
    if (existing.owner !== opts.owner || existing.registry !== opts.registry) {
      throw new Error('CLI session is already bound to a different owner or registry');
    }
    return existing.tab;
  }
  const binding = { ...opts };
  const tab = Promise.resolve().then(() => createCliWorkerTab(binding));
  bindings.set(opts.session, { owner: opts.owner, registry: opts.registry, tab });
  return tab;
}

async function createCliWorkerTab(opts: CliWorkerTabBinding): Promise<CliWorkerTab> {
  let pane: string;
  try {
    const opened = opts.core.openVirtual({ ws: opts.ws, cwd: opts.cwd, title: opts.title, text: '' });
    if (opened.exitCode !== 0) throw new Error(opened.message);
    const parsed: unknown = JSON.parse(opened.message);
    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { pane?: unknown }).pane !== 'string') throw new Error('els-pane-id-missing');
    pane = (parsed as { pane: string }).pane;
  } catch (error) { await opts.session.close(); throw error; }
  let state: WorkerState = 'working';
  let ended = false;
  let complete: ((outcome: WorkerCompletionOutcome, reason: string | null) => void) | undefined;
  const accepted = new Set<string>();
  const off = opts.session.onEvent(event => {
    if (event.kind !== 'state' || ended) return;
    state = event.state;
    opts.core.patchVirtual(pane, { state: workerStateToPane(state) });
    if (state === 'done' || state === 'failed') {
      ended = true;
      complete?.(state, null);
      off();
      void opts.session.close().catch(() => {});
    } else opts.registry.updateState?.(pane, state);
  });
  const worker: UnifiedWorker = {
    id: pane, kind: 'cli', owner: opts.owner, title: opts.title, host: opts.host ?? null,
    place: { runtime: 'process', ...(opts.host ? { host: opts.host } : {}) },
    get state() { return state; },
    stop() {
      if (ended) return;
      ended = true; state = 'failed';
      opts.core.patchVirtual(pane, { state: 'exited' });
      off();
      void opts.session.interrupt().catch(() => {}).finally(() => opts.session.close().catch(() => {}));
    },
    onCompletion(cb) { complete = cb; return { dispose() { complete = undefined; } }; },
  };
  try { opts.registry.register(worker); } catch (error) {
    off(); opts.core.closeVirtual(pane); await opts.session.close(); throw error;
  }
  return {
    pane, worker, state: () => state,
    async deliver(op, envelope) {
      const base = { op, envelopeId: envelope.id };
      if (envelope.to !== pane) return { ...base, ok: false, code: 'not-addressed' };
      if (ended) return { ...base, ok: false, code: 'terminal' };
      const key = `${op}:${envelope.dedupeKey ?? envelope.id}`;
      if (accepted.has(key)) return { ...base, ok: false, code: 'duplicate' };
      accepted.add(key);
      try { await (op === 'send' ? opts.session.send(envelope.body) : opts.session.steer(envelope.body)); }
      catch { accepted.delete(key); return { ...base, ok: false, code: 'transport' }; }
      opts.registry.recordInput?.(pane, op, envelope.id);
      return { ...base, ok: true, pane };
    },
    async answer(allow) {
      await opts.session.answer(allow);
      opts.registry.recordInput?.(pane, allow ? 'answer:allow' : 'answer:deny');
    },
    stop: reason => opts.registry.stop(pane, reason),
  };
}
