// DSP-ASSIGN-OBSERVE-STARVE (12-10 11:30Z KST 20:30 실측) — dsp threads.json: tick used 399 s of a 45 s budget · assign used 0.1 s
// of its 25 s slice · done 1 · deferred 3 · «행동 1/7» on every tick while 9 idle hands sat next to ready cells. The tick clock
// started at observe, so a slow observe (⊕ the elan brain turn) spent the threads' budget before they ran.
// Scene: observe takes 400 s · 7 idle hands · 7 ready cells → one tick pairs all 7 (each assign is fast) · and the thread's own
// slice still binds: assigns of 10 s each defer once the 25 s slice is spent.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, type AgentPorts } from '../runtime.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from './hand-steward.js';

const T0 = new Date('2026-12-10T11:30:00Z');

function harness(opts: { n: number; slowObserveSec: number; assignSec: number }) {
  const root = mkdtempSync(join(tmpdir(), 'dsp-starve-'));
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const seats = Array.from({ length: opts.n }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
  const hands: Hand[] = seats.map(seat => ({ seat, state: 'idle', since: T0.getTime() - 20 * 60_000 }));
  const cells: Cell[] = seats.map((_, i) => ({ id: `RDY-${i + 1}`, title: 'ready', status: 'yellow', priority: 'P0', paths: [] }));
  const hints: Record<string, Hint> = {};
  let now = T0.getTime(); let observed = false;
  const deps: DspDeps = {
    readHands: () => { observed = true; return hands.map(h => ({ ...h })); },
    readCells: () => { if (observed) now += opts.slowObserveSec * 1000; return { version: '0.4.11', cells: cells.map(c => ({ ...c })) }; },
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => { now += opts.assignSec * 1000; hints[cell] = { seat, until: new Date(now + 45 * 60_000).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: () => 700, wake: () => 'wake typed',
    clock: () => now,
  };
  return { card, ports, hints, body: createBody({ stateRoot: root, card }, deps) };
}

describe('DSP-ASSIGN-OBSERVE-STARVE', () => {
  test('a 400 s observe no longer starves the assign thread — 7 idle hands × 7 ready cells pair in one tick', async () => {
    const h = harness({ n: 7, slowObserveSec: 400, assignSec: 0.1 });
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    expect(r.deferred ?? []).toEqual([]);
    expect(Object.keys(h.hints).length).toBe(7);
  });
  test('the thread slice still binds: 10 s assigns defer after the 25 s assign slice is spent', async () => {
    const h = harness({ n: 7, slowObserveSec: 400, assignSec: 10 });
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    const paired = Object.keys(h.hints).length;
    expect(paired).toBe(3);   // 10 · 20 · 30 s used — the 4th asks with the slice spent
    expect((r.deferred ?? []).some(d => /assign 쓰레드\/틱 예산 소진/.test(String(d)))).toBe(true);
  });
});
