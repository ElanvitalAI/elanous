import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-SCAN-HEAD-OF-LINE-COOLDOWN',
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
    let claimed = false;
    const demand: Array<{ ready: number; idle: number }> = [];
    const currentHints: Record<string, { seat: string; until: string }> = {};
    const deps: DspDeps = {
      readHands: () => [...seats.map((seat, i) => ({ seat, state: 'working' as const, cell: `HELD-${i}` })), claimed ? { seat: 'HAND-READY', state: 'working' as const, cell: 'READY-1' } : { seat: 'HAND-READY', state: 'idle' as const }],
      readCells: () => ({ version: '0.4.20', cells: [...seats.map((seat, i) => ({ id: `HELD-${i}`, title: 'held', status: 'yellow' as const, owner: seat, paths: [] })), { id: 'READY-1', title: 'ready', status: 'yellow' as const, paths: [], ...(claimed ? { owner: 'HAND-READY' } : {}) }] }),
      readHints: () => currentHints, hint: (cell, seat) => { hints.push(`${cell}@${seat}`); currentHints[cell] = { seat, until: '2026-12-18T22:05:00Z' }; }, unhint: () => false,
      recordDemand: row => { demand.push({ ready: row.ready, idle: row.idle }); },
      modelFor: () => ({ line: '', tier: 'easy' }), post: () => 123, wake: seat => { woken.push(seat); return 'woke'; },
      readStuck: () => ({ line: '10 stopped', fuel: [], tally: { count: 10, oldest: null, owners: [['OP', 10]], unobserved: [], hands: seats.map(seat => ({ seat, owner: 'OP', ageMs: 60 * 60_000, sources: ['hand'], why: 'blocked' })) } }),
    };
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
    const result = await tickAgent(card, createBody({ stateRoot: root, card }, deps), ports, now);
    const firstWoken = [...woken];
    claimed = true; // The fake worker takes the dispatched cell.
    // Read the real backlog again after the assignment; the hint persists as a fake device would.
    const after = await tickAgent(card, createBody({ stateRoot: root, card }, deps), ports, new Date(now.getTime() + 60_000));
    // E1: exactly 45 minutes is expired. A fresh world avoids assignment state affecting the boundary.
    const edgeRoot = join(root, 'edge'); mkdirSync(edgeRoot, { recursive: true });
    const edgeMemory = fileAgentMemory(edgeRoot, card.id, card.supervisor);
    const edgeState = edgeMemory.readState();
    edgeState.acted['recover-stopped-hand:HELD-0@HAND-STOP-00'] = '2026-12-18T20:35:00.000Z';
    edgeMemory.writeState(edgeState);
    claimed = false;
    const edge = await tickAgent(card, createBody({ stateRoot: edgeRoot, card }, deps), { ...ports, memory: edgeMemory }, now);
    const evidence = { hints, firstWoken, woken, demand, firstKpi: result.kpi, afterKpi: after.kpi, acted: result.acted, deferred: result.deferred, edgeActed: edge.acted };
    ctx.recorder.event('dsp.cooldown_scan', evidence);
    return hints.filter(x => x === 'READY-1@HAND-READY').length === 1 && result.acted.includes('assign:READY-1@HAND-READY') && (result.deferred ?? []).filter(x => x.startsWith('recover-stopped-hand:') && x.includes('45')).length === 10 && result.kpi === 1 && after.kpi === 0 && demand[0]?.ready === 1 && demand[1]?.ready === 0 && firstWoken.every(x => x === 'HAND-READY') && edge.acted.includes('recover-stopped-hand:HELD-0@HAND-STOP-00') && !result.acted.some(x => x.startsWith('recover-stopped-hand:'))
      ? { ok: true } : { ok: false, reason: 'cooldown blocked ready work or caused recovery', diff: JSON.stringify(evidence) };
  },
}];
