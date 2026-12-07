import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DurablePressureSimulation } from './vm-pressure-durable-simulation.js';
import { simulatedPressureBoard } from './vm-pressure-board.js';

test('renders persisted simulated decisions, recovery and handoff, never a VM operation', () => {
  const root = mkdtempSync(join(tmpdir(), 'vm-board-'));
  const path = join(root, 'simulation.sqlite');
  const sim = new DurablePressureSimulation(path);
  try {
    const now = Date.parse('2026-11-25T10:00:00Z');
    const input = { nowMs: now, pregateWaitMinutes: 11, landingQueue: 0, idleHands: 0, freeGateSlots: 1, spendMaxAgeMs: 300_000, hostPriority: ['aws1', 'aws2', 'gcp1'], stopped: ['aws1'] as const, hourlyUsd: { aws1: 1 } };
    const evidence = { approval: { id: 'fixture', dayUtc: '2026-11-25', capUsd: 10 }, spend: { source: 'fixture', dayUtc: '2026-11-25', asOfMs: now, totalUsd: 0, includesStoppedVms: true } }; // 출처: #40724 simulation fixture — arbitrary approval, not an operational budget
    sim.poll(input, evidence);
    expect(simulatedPressureBoard(path)).toContain('SIMULATION ONLY · ⑦ VM aws1');
    expect(simulatedPressureBoard(path)).toContain('$1.00/h');
    sim.poll({ ...input, pregateWaitMinutes: 0 }, evidence);
    sim.poll({ ...input, nowMs: now + 30 * 60_000, pregateWaitMinutes: 0 }, evidence);
    expect(simulatedPressureBoard(path)).toContain('aws1 stopped');
    sim.poll({ ...input, nowMs: now + 30 * 60_000 }, {});
    // Last stop remains visible; empty-ledger handoffs are tested separately.
    expect(simulatedPressureBoard(path)).toContain('SIMULATION ONLY');
  } finally { sim.close(); rmSync(root, { recursive: true, force: true }); }
});

test('missing, empty and malformed data fail safely without creating a database', () => {
  const root = mkdtempSync(join(tmpdir(), 'vm-board-'));
  try {
    const path = join(root, 'missing.sqlite');
    expect(simulatedPressureBoard(path)).toContain('unavailable or invalid');
    expect(existsSync(path)).toBe(false);
    const db = new Database(path);
    db.exec('CREATE TABLE simulation (id INTEGER PRIMARY KEY, state TEXT NOT NULL)');
    expect(simulatedPressureBoard(path)).toContain('no simulation data');
    db.query('INSERT INTO simulation VALUES (1, ?)').run(JSON.stringify({ ledger: [], handoff: 'RES: no budget' }));
    expect(simulatedPressureBoard(path)).toContain('RES: no budget');
    db.query('UPDATE simulation SET state=?').run(JSON.stringify({ ledger: [], handoff: '\u001b[2J' }));
    expect(simulatedPressureBoard(path)).toContain('unavailable or invalid');
    db.query('UPDATE simulation SET state=?').run('{');
    expect(simulatedPressureBoard(path)).toContain('unavailable or invalid');
    db.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
