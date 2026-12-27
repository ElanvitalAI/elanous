// The shipped hand-tab-health body owns recovery. Only the terminal/pane edge is simulated.
import { readScreenSignatures, type TabRow } from '../../../kit/tab-health/index.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createTabHealthBody, type TabHealthDeps } from '../../../loop-agent/v3/tab-health-kind.js';

export async function repairStoppedHands(root: string, nowMs: number, refused: string | null = null) {
  const seats = Array.from({ length: 12 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
  const stopped = new Set(seats);
  const log: string[] = [];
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
      const ok = seat !== refused;
      if (ok) stopped.delete(seat);
      const line = ok ? 'delivered' : 'terminal refused';
      log.push(`${seat}: ${line}`);
      return { ok, line };
    },
    restart: () => ({ ok: false, line: 'unexpected restart' }),
    wake: () => ({ ok: false, line: 'unexpected wake' }),
    incident: () => ({ ok: true, line: 'opened' }),
    card: () => ({ ok: true, line: 'sent' }),
    subscriptionBrains: () => ['agy', 'claude', 'grok', 'openai-codex'],
  };
  const body = createTabHealthBody({ stateRoot: root, card: gb.card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(root, gb.card.id, gb.card.supervisor), post: () => 1, beat: () => {} };
  // The shipped policy permits six resumes per tick; do not change its limits.
  for (let i = 0; i < 3; i++) await tickAgent(gb.card, body, ports, new Date(nowMs + i * 60_000), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) });
  return { stopped: [...stopped], log };
}
