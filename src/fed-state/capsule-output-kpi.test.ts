import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleOutputKpi, formatCapsuleOutputKpi, readCapsuleOutputKpi, type CapsuleOutputBatch } from './capsule-output-kpi.js';
import { fleetKpi, formatFleetKpi, readFleetEvidence } from './fleet-kpi.js';

const START = Date.parse('2026-12-20T11:00:00.000Z');
const END = Date.parse('2026-12-20T12:00:00.000Z');

test('computes usable output per memory-GB·h and disk-GB·h by level and body, including failed attempts', () => {
  const batches: CapsuleOutputBatch[] = [
    {
      at: '2026-12-20T11:00:00.000Z',
      finishedAt: '2026-12-20T11:00:00.000Z',
      executionPath: 'subagent',
      outcomes: [
        { goal: 'g0', class: 'pr', body: 'subagent', level: 'L0', wallMin: 30, peakRssMb: 512, diskMb: 0 },
        { goal: 'g1', class: 'closed-with-evidence', body: 'subagent', level: 'L1', wallMin: 60, peakRssMb: 256, diskMb: 128 },
        { goal: 'g2', class: 'no-change', body: 'subagent', level: 'L2a', wallMin: 60, peakRssMb: 512, diskMb: 256 },
      ],
    },
    {
      at: '2026-12-20T11:20:00.000Z',
      finishedAt: '2026-12-20T11:45:00.000Z',
      executionPath: 'capsule',
      outcomes: [
        { goal: 'g3', class: 'pr', body: 'child-harness', level: 'L3', wallMin: 60, peakRssMb: 2048, diskMb: 2048 },
        { goal: 'g4', class: 'agent-fail', body: 'child-harness', level: 'L3', wallMin: 60, peakRssMb: 2048, diskMb: 2048 },
      ],
    },
    {
      // Boundary: exactly at END is excluded from [start, end)
      at: '2026-12-20T12:00:00.000Z',
      finishedAt: '2026-12-20T12:00:00.000Z',
      executionPath: 'capsule',
      outcomes: [{ goal: 'g-end', class: 'pr', body: 'subagent', level: 'L0', wallMin: 60, peakRssMb: 1024, diskMb: 1024 }],
    },
    {
      // Hand mission batch is not a capsule batch
      at: '2026-12-20T11:30:00.000Z',
      finishedAt: '2026-12-20T11:35:00.000Z',
      executionPath: 'mission',
      outcomes: [{ goal: 'g-mission', class: 'pr', body: 'child-harness', level: 'L3', wallMin: 60, peakRssMb: 1024, diskMb: 1024 }],
    },
  ];

  const kpi = capsuleOutputKpi(batches, START, END);
  expect(kpi.excluded).toBe(0);
  expect(kpi.note).toBeNull();
  expect(kpi.total).toEqual({
    rows: 5,
    usableOutputs: 3,
    memoryGbHours: 5,
    diskGbHours: 4.375,
    outputPerMemoryGbHour: 0.6,
    outputPerDiskGbHour: 3 / 4.375,
  });
  expect(kpi.byLevel.L0).toEqual({
    rows: 1, usableOutputs: 1, memoryGbHours: 0.25, diskGbHours: 0, outputPerMemoryGbHour: 4, outputPerDiskGbHour: null,
  });
  expect(kpi.byLevel.L1).toEqual({
    rows: 1, usableOutputs: 1, memoryGbHours: 0.25, diskGbHours: 0.125, outputPerMemoryGbHour: 4, outputPerDiskGbHour: 8,
  });
  expect(kpi.byLevel.L2a).toEqual({
    rows: 1, usableOutputs: 0, memoryGbHours: 0.5, diskGbHours: 0.25, outputPerMemoryGbHour: 0, outputPerDiskGbHour: 0,
  });
  expect(kpi.byLevel.L3).toEqual({
    rows: 2, usableOutputs: 1, memoryGbHours: 4, diskGbHours: 4, outputPerMemoryGbHour: 0.25, outputPerDiskGbHour: 0.25,
  });
  expect(kpi.byBody.subagent).toEqual({
    rows: 3, usableOutputs: 2, memoryGbHours: 1, diskGbHours: 0.375, outputPerMemoryGbHour: 2, outputPerDiskGbHour: 2 / 0.375,
  });
  expect(kpi.byBody['child-harness']).toEqual({
    rows: 2, usableOutputs: 1, memoryGbHours: 4, diskGbHours: 4, outputPerMemoryGbHour: 0.25, outputPerDiskGbHour: 0.25,
  });
  expect(kpi.byLevelAndBody['L3:child-harness']).toEqual(kpi.byLevel.L3!);
  expect(formatCapsuleOutputKpi(kpi)).toContain('Usable output per GB·h: mem=0.6 (3/5) · disk=0.686 (3/4.375)');
  expect(formatCapsuleOutputKpi(kpi)).toContain('by-level [L0 mem=4 (1/0.25) disk=n/a (1/0), L1 mem=4 (1/0.25) disk=8 (1/0.125), L2a mem=0 (0/0.5) disk=0 (0/0.25), L3 mem=0.25 (1/4) disk=0.25 (1/4)]');
  expect(formatCapsuleOutputKpi(kpi)).toContain('by-body [child-harness mem=0.25 (1/4) disk=0.25 (1/4), subagent mem=2 (2/1) disk=5.333 (2/0.375)]');
});

test('E1: no output in window reports 0 with note (both zero-output rows and empty window)', () => {
  const zeroOutput = capsuleOutputKpi([{
    at: '2026-12-20T11:10:00.000Z',
    finishedAt: '2026-12-20T11:20:00.000Z',
    executionPath: 'capsule',
    outcomes: [{ goal: 'g-fail', class: 'agent-fail', body: 'subagent', level: 'L2b', wallMin: 60, peakRssMb: 1024, diskMb: 512 }],
  }], START, END);
  expect(zeroOutput.total.outputPerMemoryGbHour).toBe(0);
  expect(zeroOutput.total.outputPerDiskGbHour).toBe(0);
  expect(zeroOutput.note).toBe('no usable output in window');
  expect(formatCapsuleOutputKpi(zeroOutput)).toContain('note=no usable output in window');

  const emptyWin = capsuleOutputKpi([], START, END);
  expect(emptyWin.total.outputPerMemoryGbHour).toBe(0);
  expect(emptyWin.total.outputPerDiskGbHour).toBe(0);
  expect(emptyWin.note).toBe('no capsule rows in window');
  expect(formatCapsuleOutputKpi(emptyWin)).toContain('note=no capsule rows in window');
});

test('E2: missing or incomplete capsule rows increment excluded count without corrupting averages', () => {
  const kpi = capsuleOutputKpi([
    {
      at: '2026-12-20T11:05:00.000Z',
      finishedAt: '2026-12-20T11:15:00.000Z',
      executionPath: 'capsule',
      goals: ['g-ok', 'g-absent', 'g-no-level', 'g-no-mem', 'g-no-disk'],
      outcomes: [
        { goal: 'g-ok', class: 'pr', body: 'subagent', level: 'L2b', wallMin: 60, peakRssMb: 1024, diskMb: 512 },
        { goal: 'g-no-level', class: 'pr', body: 'subagent', wallMin: 60, peakRssMb: 1024, diskMb: 512 },
        { goal: 'g-no-mem', class: 'pr', body: 'subagent', level: 'L1', wallMin: 60, peakRssMb: null, diskMb: 128 },
        { goal: 'g-no-disk', class: 'pr', body: 'child-harness', level: 'L3', wallMin: 60, peakRssMb: 2048, diskMb: null },
      ],
    },
    {
      at: '2026-12-20T11:20:00.000Z',
      finishedAt: '2026-12-20T11:30:00.000Z',
      executionPath: 'capsule',
      goals: ['g-unharvested-1', 'g-unharvested-2'],
    },
    {
      // Still running placed batch with no outcomes yet is not counted as missing
      at: '2026-12-20T11:50:00.000Z',
      state: 'placed',
      executionPath: 'capsule',
      goals: ['g-running'],
    },
  ], START, END);

  expect(kpi.excluded).toBe(6);
  expect(kpi.total).toEqual({
    rows: 1, usableOutputs: 1, memoryGbHours: 1, diskGbHours: 0.5, outputPerMemoryGbHour: 1, outputPerDiskGbHour: 2,
  });
  expect(formatCapsuleOutputKpi(kpi)).toContain('excluded=6');
});

test('reads level from capsule-workspace.jsonl and disk bytes from capsule-ws/ledger.sqlite', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-output-kpi-'));
  try {
    mkdirSync(join(root, 'loop-agents', 'fleet-conductor'), { recursive: true });
    mkdirSync(join(root, 'capsule-ws'), { recursive: true });
    const wsPath = join(root, 'capsule-ws', 'g-ws');
    const db = new Database(join(root, 'capsule-ws', 'ledger.sqlite'));
    db.exec('CREATE TABLE rows(path TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.query('INSERT INTO rows VALUES (?, ?)').run(wsPath, JSON.stringify({ path: wsPath, bytes: 512 * 1024 * 1024, upperBytes: 256 * 1024 * 1024 }));
    db.close();

    writeFileSync(join(root, 'capsule-workspace.jsonl'), `${JSON.stringify({ level: 'L2b', tag: 'verb:make', goal: 'g-ws', root: wsPath })}\n`);
    writeFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
      batches: {
        b1: {
          at: '2026-12-20T11:00:00.000Z',
          finishedAt: '2026-12-20T11:30:00.000Z',
          executionPath: 'subagent',
          outcomes: [{ goal: 'g-ws', class: 'pr', body: 'subagent', wallMin: 60, peakRssMb: 512 }],
        },
      },
    }));

    const kpi = readCapsuleOutputKpi(root, START, END);
    expect(kpi.provenance).toBe('available');
    expect(kpi.excluded).toBe(0);
    expect(kpi.byLevel.L2b).toEqual({
      rows: 1, usableOutputs: 1, memoryGbHours: 0.5, diskGbHours: 0.25, outputPerMemoryGbHour: 2, outputPerDiskGbHour: 4,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unavailable ledger stays unmeasured', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-output-missing-'));
  try {
    const kpi = readCapsuleOutputKpi(root, START, END);
    expect(kpi.provenance).toBe('unavailable');
    expect(kpi.total.outputPerMemoryGbHour).toBeNull();
    expect(formatCapsuleOutputKpi(kpi)).toBe('Usable output per GB·h: UNMEASURED (capsule ledger unavailable)');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([false, true])('preserves subagent completion counts and hourly trends when fleet and subagent ledgers coexist (fleet event: %s)', hasFleetEvent => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-coexist-'));
  try {
    const fleetDir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(fleetDir, { recursive: true });
    mkdirSync(join(root, 'subagents'), { recursive: true });
    const batches = hasFleetEvent ? { b1: { finishedAt: '2026-12-20T10:30:00.000Z', outcomes: [{ goal: 'fleet-goal', class: 'pr', body: 'child-harness' }] } } : {};
    writeFileSync(join(fleetDir, 'ledger.json'), JSON.stringify({ batches }));
    writeFileSync(join(root, 'subagents', 'kpi.jsonl'), JSON.stringify({ at: START + 30 * 60_000, ev: 'end', session: 's', taskId: 't', where: 'local', ok: true }) + '\n');
    const evidence = readFleetEvidence(root);
    const kpi = fleetKpi(evidence, END);
    expect(kpi.jobs).toBe(hasFleetEvent ? 2 : 1);
    expect(kpi.trend[23]?.jobs).toBe(1);
    expect(kpi.trend[23]?.status).toBe('observed');
    expect(kpi.trend[22]?.jobs).toBe(hasFleetEvent ? 1 : 0);
    if (hasFleetEvent) expect(evidence.jobs).toContainEqual({ id: 'b1/fleet-goal', at: START - 30 * 60_000, subagent: false, usable: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('keeps measured fleet KPIs when a completion-only subagent row coexists', () => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-measured-coexist-'));
  try {
    const fleetDir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(fleetDir, { recursive: true });
    mkdirSync(join(root, 'subagents'), { recursive: true });
    writeFileSync(join(fleetDir, 'ledger.json'), JSON.stringify({ batches: {
      b1: {
        finishedAt: '2026-12-20T11:30:00.000Z',
        outcomes: [{ goal: 'fleet-goal', class: 'pr', body: 'subagent', level: 'L1', usableOutputs: 1, memoryGbHours: 2, diskGbHours: 4 }],
      },
    } }));
    writeFileSync(join(fleetDir, 'scheduler-ledger.json'), JSON.stringify({ samples: {
      'b1/fleet-goal': { escalated: false },
    } }));
    writeFileSync(join(root, 'subagents', 'kpi.jsonl'), JSON.stringify({ at: Date.parse('2026-12-20T11:45:00.000Z'), ev: 'end', session: 's', taskId: 't', where: 'local', ok: true }) + '\n');

    const kpi = fleetKpi(readFleetEvidence(root), END);
    expect(kpi.jobs).toBe(2);
    expect(kpi.usableOutputs).toBe(1);
    expect(kpi.usablePerMemoryGbHour).toBe(0.5);
    expect(kpi.usablePerDiskGbHour).toBe(0.25);
    expect(kpi.subagentShare).toBe(1);
    expect(kpi.promotionRate).toBe(0);
    expect(kpi.overIsolationRate).toBe(0);
    expect(formatFleetKpi(kpi)).not.toContain('UNMEASURED');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
