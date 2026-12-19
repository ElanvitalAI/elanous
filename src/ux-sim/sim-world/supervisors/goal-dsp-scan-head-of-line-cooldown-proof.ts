import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DSP-SCAN-HEAD-OF-LINE-COOLDOWN-PROOF',
  title: 'Ten cooling recoveries do not starve one ready assignment',
  async run(ctx) {
    const now = new Date('2026-12-18T21:20:00Z');
    const root = join(ctx.universeRoot, `cooldown-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const card = loadCard('dsp');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const seats = Array.from({ length: 10 }, (_, i) => `HAND-STOP-${String(i).padStart(2, '0')}`);
    const state = memory.readState();
    for (const [i, seat] of seats.entries()) state.acted[`recover-stopped-hand:HELD-${i}@${seat}`] = new Date(now.getTime() - 60_000).toISOString();
    memory.writeState(state);
    const hints: string[] = []; const woken: string[] = [];
    const deps: DspDeps = {
      readHands: () => [...seats.map((seat, i) => ({ seat, state: 'working' as const, cell: `HELD-${i}` })), { seat: 'HAND-READY', state: 'idle' as const }],
      readCells: () => ({ version: '0.4.20', cells: [...seats.map((seat, i) => ({ id: `HELD-${i}`, title: 'held', status: 'yellow' as const, owner: seat, paths: [] })), { id: 'READY-1', title: 'ready', status: 'yellow' as const, paths: [] }] }),
      readHints: () => ({}), hint: (cell, seat) => { hints.push(`${cell}@${seat}`); }, unhint: () => false,
      modelFor: () => ({ line: '', tier: 'easy' }), post: () => 123, wake: seat => { woken.push(seat); return 'woke'; },
      readStuck: () => ({ line: '10 stopped', fuel: [], tally: { count: 10, oldest: null, owners: [['OP', 10]], unobserved: [], hands: seats.map(seat => ({ seat, owner: 'OP', ageMs: 60 * 60_000, sources: ['hand'], why: 'blocked' })) } }),
    };
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
    const result = await tickAgent(card, createBody({ stateRoot: root, card }, deps), ports, now);
    const evidence = { hints, woken, acted: result.acted, deferred: result.deferred };
    ctx.recorder.event('dsp.cooldown_scan', evidence);
    return hints.includes('READY-1@HAND-READY') && result.acted.some(x => x === 'assign:READY-1@HAND-READY') && !woken.some(x => seats.includes(x))
      ? { ok: true } : { ok: false, reason: 'cooldown blocked ready work or caused recovery', diff: JSON.stringify(evidence) };
  },
}];
