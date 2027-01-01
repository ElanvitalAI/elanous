import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveAutoResolveFacts } from './live.js';
import { loadIncidentPolicy, raise, readIncidents, tick } from './index.js';

test('contract incident closes only after every actual stage row is healthy and measured', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-stage-'));
  try {
    let now = new Date('2026-12-22T23:22:00Z');
    const dir = join(root, 'pipeline-check'); mkdirSync(dir, { recursive: true });
    const agent = join(root, 'loop-agents', 'run-doctor'); mkdirSync(agent, { recursive: true });
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: root, policy, facts: liveAutoResolveFacts(root, { now: () => now }) };
    const key = 'elan-contradiction:run-doctor:contract-breach+contract-breach';
    raise(io, { key, owner: 'OP', by: 'RUN-DOCTOR', detail: 'capsules 0; branches 10' }, now);
    const measured = (capsules: number | null, op_branches_new: number | null) => {
      now = new Date(now.getTime() + 60_000);
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ row: { at: now.toISOString() }, facts: { measures: { capsules, op_branches_new } } }));
      writeFileSync(join(agent, 'state.json'), JSON.stringify({ kpiOk: true, kpiHistory: [{ at: now.toISOString(), v: 0 }] }));
      tick(io, now);
      return readIncidents(io)[0]!.state;
    };
    now = new Date(now.getTime() + 60_000);
    writeFileSync(join(agent, 'state.json'), JSON.stringify({ kpiOk: true, kpiHistory: [{ at: now.toISOString(), v: 0 }] }));
    tick(io, now);
    expect(readIncidents(io)[0]!.state).not.toBe('resolved'); // missing pipeline reading
    writeFileSync(join(dir, 'last.json'), '{broken');
    expect(io.facts.stageRowsOk?.('run-doctor', now.getTime())).toBeNull(); // unreadable stage rows are unknown
    tick(io, now);
    expect(readIncidents(io)[0]!.state).not.toBe('resolved'); // failed read is not healthy
    expect(measured(7, null)).not.toBe('resolved');
    expect(measured(7, 10)).not.toBe('resolved');
    expect(measured(7, 20)).toBe('resolved');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('mixed contradiction remains open until both stage rows and primary KPI recover', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-mixed-recovery-'));
  try {
    let now = new Date('2026-12-22T23:22:00Z');
    const dir = join(root, 'pipeline-check'); mkdirSync(dir, { recursive: true });
    const agent = join(root, 'loop-agents', 'run-doctor'); mkdirSync(agent, { recursive: true });
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: root, policy, facts: liveAutoResolveFacts(root, { now: () => now }) };
    const key = 'elan-contradiction:run-doctor:contract-breach+acted-0';
    expect(raise(io, { key, owner: 'OP', by: 'RUN-DOCTOR', detail: 'mixed causes' }, now).outcome).toBe('opened');
    now = new Date('2026-12-22T23:23:00Z');
    const healthyCapsules = 7;
    const healthyBranches = 20;
    writeFileSync(join(dir, 'last.json'), JSON.stringify({ row: { at: now.toISOString() }, facts: { measures: { capsules: healthyCapsules, op_branches_new: healthyBranches } } }));
    tick(io, now);
    expect(readIncidents(io)[0]!.state).not.toBe('resolved');
    writeFileSync(join(agent, 'state.json'), JSON.stringify({ kpiOk: false, kpiHistory: [{ at: now.toISOString(), v: 0 }] }));
    tick(io, now);
    expect(readIncidents(io)[0]!.state).not.toBe('resolved');
    writeFileSync(join(agent, 'state.json'), JSON.stringify({ kpiOk: true, kpiHistory: [{ at: now.toISOString(), v: 0 }] }));
    tick(io, now);
    expect(readIncidents(io)[0]!.state).toBe('resolved');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an empty stage reading cannot close an open contract incident', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-stage-empty-'));
  try {
    const now = new Date('2026-12-22T23:22:00Z');
    const dir = join(root, 'pipeline-check'); mkdirSync(dir, { recursive: true });
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: root, policy, facts: liveAutoResolveFacts(root, { now: () => now }) };
    const key = 'elan-contradiction:run-doctor:contract-breach';
    expect(raise(io, { key, owner: 'OP', by: 'RUN-DOCTOR', detail: 'stage fault' }, new Date('2026-12-22T23:21:00Z')).outcome).toBe('opened');
    writeFileSync(join(dir, 'last.json'), '');
    expect(io.facts.stageRowsOk?.('run-doctor', Date.parse('2026-12-22T23:21:00Z'))).toBeNull();
    tick(io, now);
    expect(readIncidents(io)[0]!.state).not.toBe('resolved');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an expired healthy stage reading cannot resolve an incident', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-stage-expiry-'));
  try {
    const dir = join(root, 'pipeline-check'); mkdirSync(dir, { recursive: true });
    let now = new Date('2026-12-22T23:22:00.000Z');
    const policy = loadIncidentPolicy().policy!;
    const io = { stateRoot: root, policy, facts: liveAutoResolveFacts(root, { now: () => now }) };
    const key = 'elan-contradiction:run-doctor:contract-breach';
    const healthyCapsules = 7;
    const healthyBranches = 20;
    expect(raise(io, { key, owner: 'OP', by: 'RUN-DOCTOR', detail: 'stage fault' }, new Date('2026-12-22T23:21:00.000Z')).outcome).toBe('opened');
    writeFileSync(join(dir, 'last.json'), JSON.stringify({ row: { at: '2026-12-22T23:22:00.000Z' }, facts: { measures: { capsules: healthyCapsules, op_branches_new: healthyBranches } } }));
    now = new Date('2026-12-23T00:37:00.000Z');
    expect(io.facts.stageRowsOk?.('run-doctor', Date.parse('2026-12-22T23:21:00.000Z'))).toBe(true);
    now = new Date('2026-12-23T00:37:00.001Z');
    expect(io.facts.stageRowsOk?.('run-doctor', Date.parse('2026-12-22T23:21:00.000Z'))).toBeNull();
    tick(io, now);
    expect(readIncidents(io)[0]!.state).not.toBe('resolved');
    now = new Date('2026-12-23T00:37:00.002Z');
    writeFileSync(join(dir, 'last.json'), JSON.stringify({ row: { at: '2026-12-23T00:37:00.002Z' }, facts: { measures: { capsules: healthyCapsules, op_branches_new: healthyBranches } } }));
    tick(io, now);
    expect(readIncidents(io)[0]!.state).toBe('resolved');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stage recovery requires a known reading after the incident and not in the future', () => {
  const root = mkdtempSync(join(tmpdir(), 'incident-stage-time-'));
  try {
    const dir = join(root, 'pipeline-check'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-22T23:22:00Z');
    const facts = liveAutoResolveFacts(root, { now: () => now });
    const healthyCapsules = 7;
    const write = (at: string) => writeFileSync(join(dir, 'last.json'), JSON.stringify({
      row: { at }, facts: { measures: { capsules: healthyCapsules, op_branches_new: 20 } },
    }));
    write('2026-12-22T23:22:00.000Z');
    expect(facts.stageRowsOk?.('run-doctor', now.getTime())).toBeNull();
    write('2026-12-22T23:22:01.000Z');
    expect(facts.stageRowsOk?.('run-doctor', now.getTime() - 1000)).toBeNull();
    write('2026-12-22T23:22:00.000Z');
    expect(facts.stageRowsOk?.('run-doctor', now.getTime() - 1000)).toBe(true);
    expect(facts.stageRowsOk?.('no-such-owner', now.getTime() - 1000)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
