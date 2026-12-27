// Product recovery seam for hand-tab-health. The only injected edge is the pane/fed snapshot computer;
// detection, policy, resume actions, case ledger, and tick execution stay on the shipped body.
import { readScreenSignatures, type TabRow } from '../../kit/tab-health/index.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, type AgentPorts } from '../runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from './graph-body.js';
import { createTabHealthBody, type TabHealthDeps } from './tab-health-kind.js';

export interface StoppedHandsRecoveryBoundary {
  /** The external pane/fed-state observation, replaced by the scene only at this boundary. */
  readonly publish?: (nowMs: number, stopped: readonly string[]) => void;
  /** A terminal which refuses one resume is an edge case, not a policy choice. */
  readonly refused?: string | null;
  /** Missing or damaged observation input is fail-closed: explain it and do not touch the recovery ladder. */
  readonly input?: { readonly available: boolean; readonly reason: string };
}

export async function recoverStoppedHands(root: string, nowMs: number, boundary: StoppedHandsRecoveryBoundary = {}) {
  const seats = Array.from({ length: 12 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
  const stopped = new Set(seats);
  const log: string[] = [];
  if (boundary.input && !boundary.input.available) {
    const reason = boundary.input.reason.trim() || 'hand observation missing or damaged';
    return { stopped: [...stopped], log: [`refused: ${reason}`] };
  }
  const gb = readGraphBody('hand-tab-health');
  const deps: TabHealthDeps = {
    rows: now => seats.map(seat => ({
      seat, role: 'hand', pane: stopped.has(seat) ? 'IDLE' : 'WORKING',
      since: new Date(now.getTime() - 35 * 60_000).toISOString(), build: { age: 'current' }, stalled: false, queue: 0,
      lastTurn: { at: new Date(now.getTime() - 120_000).toISOString(), outcome: stopped.has(seat) ? 'did' : 'running' },
      mail: { unacked: 0, oldestAgeMin: null }, hand: { state: stopped.has(seat) ? 'idle' : 'working', cell: null },
      session: `sess-${seat}`, seatStateExists: true, seatRegistered: true, mailWatchConnected: true,
    } as TabRow)),
    screens: wanted => new Map(wanted.map(seat => [seat, stopped.has(seat) ? '✘ Could not process the request.\n❯ ' : '⠋ Working… (esc to interrupt)'])),
    signatures: () => readScreenSignatures(),
    resume: seat => {
      const ok = seat !== boundary.refused;
      if (ok) stopped.delete(seat);
      log.push(`${seat}: ${ok ? 'delivered' : 'terminal refused'}`);
      return { ok, line: ok ? 'delivered' : 'terminal refused' };
    },
    restart: () => ({ ok: false, line: 'unexpected restart' }),
    wake: () => ({ ok: false, line: 'unexpected wake' }),
    incident: () => ({ ok: true, line: 'opened' }),
    card: () => ({ ok: true, line: 'sent' }),
    subscriptionBrains: () => ['agy', 'claude', 'grok', 'openai-codex'],
  };
  const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(root, gb.card.id, gb.card.supervisor), post: () => 1, beat: () => {} };
  // The shipped graph policy permits six resume actions per tick; preserve that live limit.
  for (let i = 0; i < 3; i++) {
    const tickMs = nowMs + i * 60_000;
    await tickAgent(gb.card, body, ports, new Date(tickMs), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
    boundary.publish?.(tickMs, [...stopped]);
  }
  return { stopped: [...stopped], log };
}
