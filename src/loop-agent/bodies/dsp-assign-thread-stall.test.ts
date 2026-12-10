// DSP-ASSIGN-THREAD-STALL (12-09 16:0x KST) — two live defects of the assign thread:
// ① a tick whose observe (⊕ the elan brain turn inside it) outran tick_budget_sec deferred EVERY assign («쓰레드/틱 예산
//    소진») → acted-0 stayed open → the brain ran again next tick → the spiral. Progress floor: the first item always runs.
// ② assign lag counted ready cells with NO idle hand (a hand shortage) as the thread's backlog (694분 → RUN-DOCTOR → OP).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, type AgentPorts } from '../runtime.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from './hand-steward.js';

const T0 = new Date('2026-12-09T06:54:00Z');

function harness(opts: { idle: boolean; slowObserveSec: number }) {
  const root = mkdtempSync(join(tmpdir(), 'dsp-stall-'));
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const hands: Hand[] = [
    opts.idle ? { seat: 'HAND-06', state: 'idle', since: T0.getTime() - 20 * 60_000 } : { seat: 'HAND-06', state: 'working', cell: 'BUSY' },
  ];
  const cells: Cell[] = [{ id: 'RDY-1', title: 'ready', status: 'yellow', priority: 'P0', paths: [] }, { id: 'BUSY', title: 'busy', status: 'yellow', paths: [] }];
  const hints: Record<string, Hint> = {};
  let now = T0.getTime(); let observed = false;
  const deps: DspDeps = {
    // the brain turn rides observe: the clock jumps past the tick budget once the board is read
    readHands: () => { observed = true; return hands.map(h => ({ ...h })); },
    readCells: () => { if (observed) now += opts.slowObserveSec * 1000; return { version: '0.4.10', cells: cells.map(c => ({ ...c })) }; },
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: new Date(now + 45 * 60_000).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: () => 700, wake: () => 'wake typed',
    clock: () => now,   // threads = the real dsp card (agent.yaml threads ⊕ policies)
  };
  return { root, card, ports, hints, body: createBody({ stateRoot: root, card }, deps) };
}

describe('DSP-ASSIGN-THREAD-STALL', () => {
  test('a tick that spent its budget in observe still runs the first assign (progress floor)', async () => {
    const h = harness({ idle: true, slowObserveSec: 84.5 });
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    expect(r.deferred ?? []).toEqual([]);
    expect(r.acted.length).toBe(1);
    expect(h.hints['RDY-1']?.seat).toBe('HAND-06');
  });
  test('ready cells with no idle hand are a shortage, not an assign backlog (pairing lag 0)', async () => {
    const h = harness({ idle: false, slowObserveSec: 0 });
    let t = T0.getTime();
    for (let i = 0; i < 6; i++) { await tickAgent(h.card, h.body, h.ports, new Date(t)); t += 30 * 60_000; }
    const state = h.ports.memory.readState();
    expect(Number(state.marks?.['thread-over:assign'] ?? '0')).toBe(0);
  });
});
