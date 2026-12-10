// DSP-ASSIGN-PAIRING-FAIL (12-09 20:0x KST · K-DSP-007 «오늘 assign 12회 실패» with idle hands ⊕ ready cells side by side):
// the failures were the DSP contending with itself — a budget-deferred assign still took the hand lease (60s quiet), so the
// brain/voice picks for the same hand in the same tick read «hand action lease is held» and counted as failures (→ park).
// ① a budget-deferred assign takes no lease · ② a lease another actor holds is «busy, next tick» (deferred, not failed).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withHandActionLease } from '../../kit/elan-resident/hand-action-lease.js';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, type AgentPorts } from '../runtime.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from './hand-steward.js';

const T0 = new Date('2026-12-09T10:08:00Z');

function harness(wakeSec: number) {
  const root = mkdtempSync(join(tmpdir(), 'dsp-pair-'));
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const hands: Hand[] = ['HAND-A', 'HAND-B', 'HAND-C'].map((seat, i) => ({ seat, state: 'idle', since: T0.getTime() - (30 - i) * 60_000 }));
  const cells: Cell[] = ['RDY-1', 'RDY-2', 'RDY-3'].map(id => ({ id, title: id, status: 'yellow', priority: 'P0', paths: [] }));
  const hints: Record<string, Hint> = {};
  let now = T0.getTime();
  const deps: DspDeps = {
    readHands: () => hands.map(h => ({ ...h })),
    readCells: () => ({ version: '0.4.10', cells: cells.map(c => ({ ...c })) }),
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: new Date(now + 45 * 60_000).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: () => 700,
    // a wake that waits for the turn start (els send) eats the assign thread's budget
    wake: () => { now += wakeSec * 1000; return 'wake typed'; },
    clock: () => now,
  };
  return { root, card, ports, hints, body: createBody({ stateRoot: root, card }, deps) };
}

describe('DSP-ASSIGN-PAIRING-FAIL', () => {
  test('a budget-deferred assign leaves the hand free — no self-inflicted «lease is held»', async () => {
    const h = harness(40);
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    expect(r.failed).toEqual([]);
    expect(r.acted.length).toBe(1);
    expect((r.deferred ?? []).length).toBe(2);
    // the deferred hands were never leased: another actor (RUN-DOCTOR) or the next pick can take them now
    for (const seat of ['HAND-B', 'HAND-C']) {
      expect((await withHandActionLease(h.root, seat, T0, async () => 'ok')).acquired).toBe(true);
    }
  });

  test('a lease another actor holds is deferred (busy), never a failure that parks the pairing', async () => {
    const h = harness(0);
    let release!: () => void;
    const holding = withHandActionLease(h.root, 'HAND-A', T0, () => new Promise<void>(res => { release = res; }));
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    release(); await holding;
    expect(r.failed).toEqual([]);
    expect((r.deferred ?? []).some(l => l.includes('HAND-A') && l.includes('lease is held'))).toBe(true);
    expect(r.acted.length).toBe(2);
    expect(Object.keys(h.ports.memory.readState().failStreak ?? {})).toEqual([]);
  });
});
