import { userInfo } from 'node:os';
import { basename } from 'node:path';
import launcherPolicy from '../../graphs/policies/desktop-terminal-launchers.yaml';
import { debug } from '../debug/log.js';
import type { PaneEventFacts } from '../maturity/desktop-overview.js';
import { parseDesktopTerminalLaunchers } from '../maturity/desktop-terminal-launchers.js';
import { callingSeat, localWorldHost } from '../resource-ledger/world-register.js';
import { actorStateQuietly, registerActorQuietly, releaseActorQuietly, type ActorDecl } from '../worker/actor-register.js';
import { isWorkerState, type WorkerState } from '../worker/contract.js';
import { desktopPaneEvents } from './pane-events-host.js';

type PaneInput = { terminalId: string; cwd: string; launcher?: unknown };
type StateEvent = Pick<PaneEventFacts, 'state' | 'code' | 'reason'>;

export function desktopPaneWorldActor(
  { terminalId, host, cwd, launcher, owner }: PaneInput & { host: string; owner?: string },
): ActorDecl {
  const shell = parseDesktopTerminalLaunchers(launcherPolicy).launchers.some(entry => entry.id === launcher)
    ? String(launcher) : 'unknown'; // not told which launcher started the pane: say so, never guess a shell
  return {
    id: `pane:desktop/${terminalId}@${host}`, kind: 'pane', host, owner,
    purpose: `${shell} · ${basename(cwd) || cwd}`, placement: 'local', capabilities: { shell },
  };
}

const source = 'desktop-pane-events';
const active = new Map<string, { id: string; instance: object }>();
const closed = new WeakSet<object>();

function defer(terminalId: string, work: () => void): void {
  if (!terminalId.startsWith('split-')) return;
  // Let the ACP response or pane-event acknowledgement flush first.
  setImmediate(() => {
    try { work(); }
    catch (error) {
      debug.log('world-registry', 'pane-actor-adapter-failed', { terminalId, error: String(error) }, { level: 'warn' });
    }
  });
}

export function registerDesktopPaneQuietly(input: PaneInput, instance: object): void {
  defer(input.terminalId, () => {
    const decl = desktopPaneWorldActor({ ...input, host: localWorldHost(), owner: callingSeat() ?? userInfo().username });
    if (!registerActorQuietly(decl, source)) return;
    active.set(input.terminalId, { id: decl.id, instance });
    if (closed.has(instance)) closePane(input.terminalId, instance);
    else publishState(input.terminalId, desktopPaneEvents().get(input.terminalId).event);
  });
}

function closePane(terminalId: string, instance: object): void {
  closed.add(instance);
  const pane = active.get(terminalId);
  if (pane?.instance !== instance) return;
  releaseActorQuietly(pane.id, source);
  active.delete(terminalId);
}

export function offDesktopPaneQuietly(terminalId: string, instance: object): void {
  defer(terminalId, () => closePane(terminalId, instance));
}

function workerState(event: StateEvent): WorkerState | undefined {
  switch (event.code) {
    case 'STALLED': return 'stalled';
    case 'WAITING_APPROVAL': case 'WAITING_REPLY': return 'needs-approval';
    case 'BLOCKED': return event.reason === 'PROVIDER_ERROR' ? 'failed' : 'needs-approval';
    case 'EXITED': return 'done';
  }
  if (event.state === 'waiting-input' || event.state === 'blocked') return 'needs-approval';
  if (event.state === 'exited') return 'done';
  if (isWorkerState(event.state)) return event.state;
}

function publishState(terminalId: string, event: StateEvent | null): void {
  const pane = active.get(terminalId);
  if (!pane || !event || closed.has(pane.instance)) return;
  const state = workerState(event);
  if (state) actorStateQuietly(pane.id, state, source);
}

export function heartbeatDesktopPaneQuietly(terminalId: string, event: StateEvent): void {
  defer(terminalId, () => publishState(terminalId, event));
}
