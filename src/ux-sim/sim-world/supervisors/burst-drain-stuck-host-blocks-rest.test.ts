import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, raise as incidentRaise, resolve as incidentResolve, type IncidentIo } from '../../../kit/incident/index.js';
import { dueLeases, loadLeases, requestLease, updateLease } from '../../../res-graphs/burst.js';
import { runNode, type NodeContext, type NodeDeps } from '../../../res-graphs/res-nodes.js';
import { loadDrainStopPolicy } from '../../../res-graphs/vm-actuator-one.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './burst-drain-stuck-host-blocks-rest.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

describe('BURST-DRAIN-STUCK-HOST-BLOCKS-REST', () => {
  test('a stop after a failure records an unavailable incident resolver without crashing', () => {
    const base = mkdtempSync(join(tmpdir(), 'burst-drain-no-resolver-'));
    roots.push(base);
    const seat = join(base, 'seat');
    const state = join(base, 'state');
    const resRoot = join(seat, 'RES', 'graph-state');
    const now = new Date('2026-12-20T01:00:00Z');
    const lease = requestLease(resRoot, { host: 'sim-no-resolver', ttlMin: 30, reason: 'sim', requester: 'OP' }, now);
    updateLease(resRoot, lease.id, { state: 'draining', stopFailures: 1 });
    const ctx: NodeContext = { graphId: 'res-burst-lease', runId: 'no-resolver', input: { stage: 'live', vars: { seatState: seat, stateRoot: state } } };
    const deps: NodeDeps = {
      now: () => now,
      stepdownHold: () => null,
      actuate: () => ({ status: 0, stdout: '0', stderr: '' }),
      incident: { raise: () => 'raised' },
    };
    expect(runNode('lease-route', ctx, deps).outcome).toBe('drain');
    expect(runNode('lease-drain', ctx, deps).outcome).toBe('stop');
    expect(runNode('run-stop', ctx, deps).outcome).toBe('ok');
    expect(loadLeases(resRoot).find(l => l.id === lease.id)?.state).toBe('stopped');
    const receipts = readFileSync(join(resRoot, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(receipts).toContainEqual(expect.objectContaining({ kind: 'lease-stop-resolution', lease: lease.id, incident: 'no-door' }));
  });

  test('simWorldScenarios passes across seeds 1-3', async () => {
    for (const seed of [1, 2, 3]) {
      const universeRoot = mkdtempSync(join(tmpdir(), 'burst-drain-stuck-'));
      roots.push(universeRoot);
      const events: Array<{ kind: string; data: unknown }> = [];
      const ctx = {
        world: 'supervisors',
        scenarioId: 'BURST-DRAIN-STUCK-HOST-BLOCKS-REST',
        seed,
        engine: 'graph',
        universeRoot,
        recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
        device: () => { throw new Error('no device needed'); },
        random: () => 0.5,
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events.length).toBe(1);
    }
  });

  test('crash-recovery: restart after incident raise before stopEscalatedAt persists neither loses the lease nor notifies twice', () => {
    const base = mkdtempSync(join(tmpdir(), 'burst-drain-crash-'));
    roots.push(base);
    const seat = join(base, 'seat');
    const state = join(base, 'state');
    const resRoot = join(seat, 'RES', 'graph-state');
    mkdirSync(resRoot, { recursive: true });
    mkdirSync(state, { recursive: true });

    const policy = loadDrainStopPolicy();
    const incidentPolicy = loadIncidentPolicy().policy!;
    const mails: string[] = [];
    const io: IncidentIo = { stateRoot: state, policy: incidentPolicy, notify: n => { mails.push(`${n.to}:${n.key}`); } };
    const now = new Date('2026-12-20T01:00:00Z');
    const lease = requestLease(resRoot, { host: 'sim-crash-host', ttlMin: 30, reason: 'crash', requester: 'OP' }, now);
    updateLease(resRoot, lease.id, { state: 'draining', stopFailures: policy.maxAttempts, lastStopFailedAt: now.toISOString() });

    // Simulate process dying right after raising the incident (before stopEscalatedAt is written on lease).
    incidentRaise(io, {
      key: `burst-drain-stuck:${lease.id}`,
      owner: policy.incident.owner,
      coordinator: policy.incident.coordinator,
      severity: policy.incident.severity,
      detail: 'pre-crash escalation',
      by: 'graph:res-burst-lease',
      refs: [`lease:${lease.id}`],
    }, now);
    expect(mails.length).toBe(1);

    // Restarted process runs after backoff and fails stop again -> merges incident (0 extra mails) and persists stopEscalatedAt.
    const later = new Date(now.getTime() + (policy.backoffMin + 1) * 60_000);
    const deps: NodeDeps = {
      now: () => later,
      stepdownHold: () => null,
      actuate: step => step === 'inflight'
        ? { status: 0, stdout: '0\n', stderr: '' }
        : { status: 1, stdout: '', stderr: 'stop failed' },
      incident: {
        raise: (input, t) => incidentRaise(io, input, t).outcome,
        resolve: (key, why, t) => (incidentResolve(io, key, { by: 'graph:res-burst-lease', why }, t) ? 'resolved' : 'none'),
      },
    };
    const ctx = (runId: string): NodeContext => ({
      graphId: 'res-burst-lease',
      runId,
      input: { window: runId, stage: 'live', vars: { seatState: seat, stateRoot: state } },
    });
    expect(runNode('lease-route', ctx('r1'), deps).outcome).toBe('drain');
    expect(runNode('lease-drain', ctx('r1'), deps).outcome).toBe('stop');
    expect(runNode('run-stop', ctx('r1'), deps).outcome).toBe('fail');
    expect(mails.length).toBe(1);
    const updated = loadLeases(resRoot).find(l => l.id === lease.id)!;
    expect(updated.state).toBe('draining');
    expect(updated.stopEscalatedAt).toBe(later.toISOString());
    expect(existsSync(join(resRoot, 'receipts.jsonl'))).toBe(true);
    expect(readFileSync(join(resRoot, 'receipts.jsonl'), 'utf8')).toContain('"kind":"lease-stop-escalated"');
  });

  test('healthy due lease still ranks ahead of stuck lease even after backoff elapses', () => {
    const base = mkdtempSync(join(tmpdir(), 'burst-drain-rank-'));
    roots.push(base);
    const policy = loadDrainStopPolicy();
    const t0 = new Date('2026-12-20T01:00:00Z');
    const stuck = requestLease(base, { host: 'sim-stuck-rank', ttlMin: 30, reason: 'stuck', requester: 'OP' }, t0);
    updateLease(base, stuck.id, { state: 'draining', stopFailures: policy.maxAttempts, lastStopFailedAt: t0.toISOString() });
    const healthy = requestLease(base, { host: 'sim-healthy-rank', ttlMin: 30, reason: 'healthy', requester: 'OP' }, new Date(t0.getTime() + 60_000));
    updateLease(base, healthy.id, { state: 'active', startedAt: t0.toISOString(), endsAt: new Date(t0.getTime() + 30 * 60_000).toISOString() });

    const afterBackoff = new Date(t0.getTime() + (policy.backoffMin + 5) * 60_000);
    const due = dueLeases(base, afterBackoff, policy);
    expect(due.map(d => d.lease.id)).toEqual([healthy.id, stuck.id]);
  });
});

for (const id of ['MAIN-RED-WAVE-669', 'MAIN-RED-WAVE-669-CRASH']) {
  test(`${id} repeats in the same universe`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'drain-recovery-'));
    roots.push(universeRoot);
    const scenario = simWorldScenarios.find(s => s.id === id)!;
    const events: unknown[] = [];
    const ctx = {
      world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (_kind: string, data: unknown) => { events.push(data); } },
      device: () => { throw new Error('no device needed'); }, random: () => 0.5,
    } as unknown as SimWorldScenarioContext;
    for (let run = 0; run < 2; run++) expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(2);
  });
}
