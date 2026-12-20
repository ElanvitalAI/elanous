// MISSION-NAME-ONE (WORKER-UNIFY §6-6) — contract WorkerEvent bridge for `eln mission` (process) and `agent-mission` (PTY).
//
// Both doors emit the neutral worker contract vocabulary (src/worker/contract.ts):
//   - stdout/stderr lines from process runners become `output` / `tool` / `state` events (never ignored)
//   - PTY driver observes `working`, `needs-approval`, `stalled`, and emits `agentMissionResultWorkerView` as terminal `state` + `result`
//   - optional WorkerRegistryStore projection records the exact lifecycle in the nexus worker ledger.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug, redactSecretText } from '../debug/log.js';
import { appendAuditLineSafe, readAuditTail } from '../kit/audit-ledger/index.js';
import type { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { isWorkerState, type WorkerArtifact, type WorkerEvent, type WorkerState } from '../worker/contract.js';
import { agentMissionResultWorkerView, missionOutWorkerView, type MissionWorkerView } from './mission-name.js';
import type { MissionOutStatus } from './mission-out.js';

export type MissionWorkerEventSink = (event: WorkerEvent) => void;

export interface MissionWorkerEventRecord {
  readonly ts: string;
  readonly missionId: string;
  readonly event: WorkerEvent;
}

export type MissionWorkerRegistryPort = Pick<
  WorkerRegistryStore,
  'registerWorker' | 'recordWorkerPid' | 'setActualState' | 'appendEvent' | 'getWorker'
>;

export interface MissionWorkerRegistryBinding {
  readonly workerId: string;
  readonly parent?: string;
  readonly goal?: string;
  readonly paneId?: string;
  readonly owner?: string;
  readonly kind?: 'pane-agent' | 'cli';
  readonly bindings?: readonly ('pty' | 'cli')[];
}

const APPROVAL_TEXT_RE = /\b(?:needs[- ]approval|approval required|permission required|do you trust|trust this folder|trust the files|allow tool|approve this|waiting for approval|proceed\?\s*\[[yY]\/[nN]\])\b|승인\s*필요|권한\s*허용|폴더\s*신뢰/i;
const STALLED_TEXT_RE = /\b(?:stalled|no output for|heartbeat missed|timed out waiting|session frozen|worker stuck)\b|응답\s*없음|멈춤\s*감지/i;
const APPROVAL_EVENT_TYPES = new Set(['permission_request', 'needs_approval', 'needs-approval', 'approval_required', 'input_required']);
const STALLED_EVENT_TYPES = new Set(['stalled', 'stall', 'heartbeat_timeout', 'idle_timeout']);

export function missionWorkerEventsPath(root: string, missionId: string): string {
  return join(root, 'agent-missions', `${missionId}.worker-events.jsonl`);
}

export function toWorkerArtifact(path: string): WorkerArtifact {
  let sha256: string;
  try {
    sha256 = existsSync(path)
      ? createHash('sha256').update(readFileSync(path)).digest('hex')
      : createHash('sha256').update(path).digest('hex');
  } catch {
    sha256 = createHash('sha256').update(path).digest('hex');
  }
  return { path, sha256 };
}

function summarizeWorkerEventForDebug(event: WorkerEvent): Record<string, unknown> {
  if (event.kind === 'state') return { kind: event.kind, state: event.state, ...(event.message ? { message: event.message } : {}) };
  if (event.kind === 'result') return { kind: event.kind, ok: event.ok, ...(event.summary ? { summary: event.summary } : {}) };
  if (event.kind === 'tool') return { kind: event.kind, name: event.name, phase: event.phase };
  if (event.kind === 'output') return { kind: event.kind, stream: event.stream, chars: event.text.length };
  return { kind: event.kind };
}

export function appendMissionWorkerEvent(
  root: string,
  missionId: string,
  event: WorkerEvent,
  now: () => Date = () => new Date(),
): MissionWorkerEventRecord {
  const record: MissionWorkerEventRecord = { ts: now().toISOString(), missionId, event };
  appendAuditLineSafe(missionWorkerEventsPath(root, missionId), JSON.stringify(record));
  try {
    debug.log('agent-mission', 'worker-event', { missionId, ...summarizeWorkerEventForDebug(event) });
  } catch { /* fail-soft: debug sink must not block mission worker */ }
  return record;
}

export function readMissionWorkerEvents(root: string, missionId: string): MissionWorkerEventRecord[] {
  const rows = readAuditTail<Record<string, unknown>>(missionWorkerEventsPath(root, missionId), 0);
  const out: MissionWorkerEventRecord[] = [];
  for (const row of rows) {
    if (typeof row.ts !== 'string' || typeof row.missionId !== 'string') continue;
    const ev = row.event;
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) continue;
    const kind = (ev as { kind?: unknown }).kind;
    if (kind !== 'state' && kind !== 'output' && kind !== 'tool' && kind !== 'result') continue;
    out.push({ ts: row.ts, missionId: row.missionId, event: ev as WorkerEvent });
  }
  return out;
}

function readOptionalString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) return redactSecretText(val.trim());
  }
  return undefined;
}

/**
 * Convert one stdout or stderr line from a mission subprocess into neutral contract WorkerEvents.
 * Guarantees no non-empty stdout line is dropped: every line yields at least one contract event.
 */
export function parseMissionStreamWorkerEvents(
  rawLine: string,
  stream: 'stdout' | 'stderr',
  prevState: WorkerState = 'working',
): WorkerEvent[] {
  const trimmed = rawLine.trim();
  if (!trimmed) return [];
  const redacted = redactSecretText(trimmed);
  const events: WorkerEvent[] = [];

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        const rawKind = typeof obj.kind === 'string' ? obj.kind : undefined;
        const rawType = typeof obj.type === 'string' ? obj.type : undefined;
        const rawSubtype = typeof obj.subtype === 'string' ? obj.subtype : undefined;
        const rawEvent = typeof obj.event === 'string' ? obj.event : undefined;
        const tag = (rawSubtype ?? rawEvent ?? rawType ?? rawKind ?? '').toLowerCase();

        // Explicit contract state event
        if ((rawKind === 'state' || rawType === 'state') && typeof obj.state === 'string' && isWorkerState(obj.state)) {
          const message = readOptionalString(obj, 'message', 'reason', 'text');
          events.push({ kind: 'state', state: obj.state, ...(message ? { message } : {}) });
          return events;
        }
        // Explicit contract result event
        if (rawKind === 'result' && typeof obj.ok === 'boolean') {
          const summary = readOptionalString(obj, 'summary', 'message', 'result');
          const artifacts = Array.isArray(obj.artifacts)
            ? obj.artifacts
              .map((x): WorkerArtifact | null => {
                if (typeof x === 'string') return toWorkerArtifact(x);
                if (x && typeof x === 'object' && typeof (x as { path?: unknown }).path === 'string' && typeof (x as { sha256?: unknown }).sha256 === 'string') {
                  return { path: (x as { path: string }).path, sha256: (x as { sha256: string }).sha256 };
                }
                return null;
              })
              .filter((x): x is WorkerArtifact => x !== null)
            : undefined;
          events.push({
            kind: 'result',
            ok: obj.ok,
            ...(summary ? { summary } : {}),
            ...(artifacts && artifacts.length > 0 ? { artifacts } : {}),
          });
          return events;
        }
        // Approval / permission request JSON event
        if (APPROVAL_EVENT_TYPES.has(tag)) {
          const message = readOptionalString(obj, 'message', 'reason', 'prompt', 'text') ?? 'approval-required';
          events.push({ kind: 'output', stream, text: redacted });
          events.push({ kind: 'state', state: 'needs-approval', message });
          return events;
        }
        // Stalled JSON event
        if (STALLED_EVENT_TYPES.has(tag)) {
          const message = readOptionalString(obj, 'message', 'reason', 'text') ?? 'stalled';
          events.push({ kind: 'output', stream, text: redacted });
          events.push({ kind: 'state', state: 'stalled', message });
          return events;
        }
        // Tool start/end JSON events (contract or Claude stream-json)
        if (rawKind === 'tool' && typeof obj.name === 'string' && (obj.phase === 'start' || obj.phase === 'end')) {
          const summary = readOptionalString(obj, 'summary', 'message');
          events.push({ kind: 'tool', name: obj.name, phase: obj.phase, ...(summary ? { summary } : {}) });
          if (prevState === 'needs-approval' || prevState === 'stalled') events.push({ kind: 'state', state: 'working' });
          return events;
        }
        if (rawType === 'tool_use' && typeof obj.name === 'string') {
          events.push({ kind: 'tool', name: obj.name, phase: 'start' });
          events.push({ kind: 'output', stream, text: redacted });
          if (prevState === 'needs-approval' || prevState === 'stalled') events.push({ kind: 'state', state: 'working' });
          return events;
        }
        if (rawType === 'content_block_start' && obj.content_block && typeof obj.content_block === 'object') {
          const block = obj.content_block as Record<string, unknown>;
          if (block.type === 'tool_use' && typeof block.name === 'string') {
            events.push({ kind: 'tool', name: block.name, phase: 'start' });
            events.push({ kind: 'output', stream, text: redacted });
            if (prevState === 'needs-approval' || prevState === 'stalled') events.push({ kind: 'state', state: 'working' });
            return events;
          }
        }
        if (rawType === 'tool_result') {
          const name = readOptionalString(obj, 'name', 'tool_name') ?? 'tool';
          events.push({ kind: 'tool', name, phase: 'end' });
          events.push({ kind: 'output', stream, text: redacted });
          if (prevState === 'needs-approval' || prevState === 'stalled') events.push({ kind: 'state', state: 'working' });
          return events;
        }
        // Claude stream-json (`claude -p --output-format stream-json`) nests tool calls in the message content:
        // {"type":"assistant","message":{"content":[{"type":"tool_use","name":"Write",…}]}} → tool start ·
        // {"type":"user","message":{"content":[{"type":"tool_result",…}]}} → tool end. The raw line stays an output event.
        if ((rawType === 'assistant' || rawType === 'user') && obj.message && typeof obj.message === 'object') {
          const content = (obj.message as Record<string, unknown>).content;
          const blocks = Array.isArray(content) ? content.filter((b): b is Record<string, unknown> => !!b && typeof b === 'object') : [];
          const starts = rawType === 'assistant' ? blocks.filter((b) => b.type === 'tool_use' && typeof b.name === 'string') : [];
          const ends = rawType === 'user' ? blocks.filter((b) => b.type === 'tool_result') : [];
          if (starts.length > 0 || ends.length > 0) {
            for (const b of starts) events.push({ kind: 'tool', name: b.name as string, phase: 'start' });
            for (let i = 0; i < ends.length; i += 1) events.push({ kind: 'tool', name: 'tool', phase: 'end' });
            events.push({ kind: 'output', stream, text: redacted });
            if (prevState === 'needs-approval' || prevState === 'stalled') events.push({ kind: 'state', state: 'working' });
            return events;
          }
        }
        // Any other structured JSON line still preserves stdout as a contract output event
        events.push({ kind: 'output', stream, text: redacted });
        const innerText = readOptionalString(obj, 'message', 'text', 'delta', 'result');
        if (innerText && APPROVAL_TEXT_RE.test(innerText)) {
          events.push({ kind: 'state', state: 'needs-approval', message: innerText });
        } else if (innerText && STALLED_TEXT_RE.test(innerText)) {
          events.push({ kind: 'state', state: 'stalled', message: innerText });
        } else if (prevState === 'needs-approval' || prevState === 'stalled') {
          events.push({ kind: 'state', state: 'working' });
        }
        return events;
      }
    } catch { /* fall through to plain text classification */ }
  }

  events.push({ kind: 'output', stream, text: redacted });
  if (APPROVAL_TEXT_RE.test(redacted)) {
    events.push({ kind: 'state', state: 'needs-approval', message: redacted });
  } else if (STALLED_TEXT_RE.test(redacted)) {
    events.push({ kind: 'state', state: 'stalled', message: redacted });
  } else if (prevState === 'needs-approval' || prevState === 'stalled') {
    events.push({ kind: 'state', state: 'working' });
  }
  return events;
}

/**
 * Observe `needs-approval`, `stalled`, or active `working` state from a PTY screen + control-loop state.
 */
export function classifyMissionPtyScreenState(
  screen: string,
  obsState?: string,
): { readonly state: 'working' | 'needs-approval' | 'stalled'; readonly message?: string } | null {
  const redacted = redactSecretText(screen);
  const lines = redacted.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const approvalLine = lines.find((line) => APPROVAL_TEXT_RE.test(line));
  if (approvalLine) return { state: 'needs-approval', message: approvalLine };
  if (obsState === 'stuck') {
    return { state: 'stalled', message: lines.at(-1) ?? 'pty-stuck' };
  }
  const stalledLine = lines.find((line) => STALLED_TEXT_RE.test(line));
  if (stalledLine) return { state: 'stalled', message: stalledLine };
  if (obsState === 'working' || obsState === 'running' || obsState === 'idle') {
    return { state: 'working' };
  }
  return null;
}

/**
 * Emit terminal contract `state` and `result` events derived from `agentMissionResultWorkerView`.
 */
export function emitMissionWorkerResultEvents(
  sink: MissionWorkerEventSink,
  result: { ok: boolean; reason?: string; detail?: string; evidencePath?: string | null },
): MissionWorkerView {
  const view = agentMissionResultWorkerView(result);
  sink({
    kind: 'state',
    state: view.state,
    ...(view.reason ? { message: view.reason } : {}),
  });
  const summary = result.detail
    ? redactSecretText(result.detail)
    : view.reason
      ? redactSecretText(view.reason)
      : undefined;
  const artifacts = result.evidencePath ? [toWorkerArtifact(result.evidencePath)] : undefined;
  sink({
    kind: 'result',
    ok: view.state === 'done',
    ...(summary ? { summary } : {}),
    ...(artifacts ? { artifacts } : {}),
  });
  return view;
}

/**
 * Resolve the public `workerState` JSON field for `eln mission status`.
 * Terminal statuses always reflect the durable terminal view (`done` or `failed` with reason);
 * live `running` missions surface observed `needs-approval` / `stalled` states from contract events.
 */
export function resolveMissionLiveWorkerView(
  status: MissionOutStatus,
  events: readonly MissionWorkerEventRecord[],
  opts: { readonly lockStale?: boolean } = {},
): MissionWorkerView {
  if (status !== 'running') return missionOutWorkerView(status);
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]!.event;
    if (ev.kind !== 'state') continue;
    if (ev.state === 'needs-approval') {
      return { state: 'needs-approval', reason: ev.message || 'approval-required' };
    }
    if (ev.state === 'stalled') {
      return { state: 'stalled', reason: ev.message || 'stalled' };
    }
    if (ev.state === 'working' || ev.state === 'idle') {
      return { state: ev.state };
    }
  }
  if (opts.lockStale) return { state: 'stalled', reason: 'lock-stale' };
  return missionOutWorkerView('running');
}

/**
 * Project neutral contract `WorkerEvent`s onto a `WorkerRegistryStore` row and its watch ledger.
 */
export function createMissionWorkerRegistrySink(
  registry: MissionWorkerRegistryPort,
  binding: MissionWorkerRegistryBinding,
): { readonly recordPid: (pid: number) => void; readonly ensureRegistered: () => void; readonly sink: MissionWorkerEventSink } {
  let generation: number | undefined;
  let lastState: WorkerState = 'working';
  const ensureRegistered = (): void => {
    if (generation !== undefined) return;
    const existing = registry.getWorker(binding.workerId);
    if (!existing) {
      generation = registry.registerWorker({
        ...(binding.parent ? { parent: binding.parent } : {}),
        id: binding.workerId,
        kind: binding.kind ?? 'pane-agent',
        ...(binding.goal ? { goal: binding.goal } : {}),
        ...(binding.paneId ? { paneId: binding.paneId } : {}),
        ...(binding.owner ? { owner: binding.owner } : {}),
        bindings: binding.bindings ?? ['pty'],
      }).generation;
      lastState = 'working';
    } else {
      generation = existing.generation;
      lastState = existing.actualState;
    }
  };
  const recordPid = (pid: number) => {
    if (!Number.isSafeInteger(pid) || pid <= 0) return;
    try {
      ensureRegistered();
      if (generation !== undefined) registry.recordWorkerPid(binding.workerId, generation, pid);
    } catch (error) {
      debug.log('agent-mission', 'worker-pid-write-failed', { workerId: binding.workerId, error: String(error) });
    }
  };

  const sink: MissionWorkerEventSink = (event) => {
    ensureRegistered();
    if (event.kind === 'state') {
      if (event.state !== lastState) {
        registry.setActualState(binding.workerId, event.state);
        lastState = event.state;
      }
      return;
    }
    if (event.kind === 'output' || event.kind === 'tool' || event.kind === 'result') {
      registry.appendEvent({
        workerId: binding.workerId,
        type: event.kind,
        paneId: binding.paneId ?? null,
      });
    }
  };

  return { ensureRegistered, recordPid, sink };
}
