import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderUpdateAllWave, runUpdateAllStep } from '../../../els/update-all-graph.js';
import { fileWaveIo, newWave, readUpdateAllWaveHistory } from '../../../els/update-all-wave.js';
import { loadUpdateAllPolicy, remoteUpdateIncidentKey, type UpdateResultRow } from '../../../els/update-all.js';
import { loadIncidentPolicy, raise, readIncidents, resolve } from '../../../kit/incident/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { retiredSeats } from '../../../nexus/world/guide/adapters/federation.js';
import { OP_ORGAN } from '../../../seat/director-seat.js';

// GOAL-RAIL-REGULAR-FAIL-UPDATEALL-UNREACHABLE-PROOF — the migrate child left its receipt and exited.
// Reopen the file at both process boundaries, run the real report step and render the CLI from disk.
async function replay(state: 'down' | 'retired' | 'ready' | 'unreadable', reason: string | null = null) {
  const root = mkdtempSync(join(tmpdir(), 'rail-update-'));
  try {
    const local = randomUUID(), remote = randomUUID(), runId = randomUUID();
    const now = new Date();
    const io = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => {} };
    const w = newWave(now, 'cli');
    w.lock = { runId, at: now.toISOString() };
    w.actor = OP_ORGAN;
    w.railRequestId = runId;
    w.desired = w.installed = 'a'.repeat(40);
    w.install = 'updated';
    w.reason = reason;
    const rows: UpdateResultRow[] = [
      { tab: `${remote}:*`, seat: '', result: 'failed', detail: 'remote migration failed' },
      { tab: `${remote}:w/t/hand`, seat: 'HAND-1', result: 'failed', detail: 'migration refused' },
    ];
    w.remote[remote] = { attempts: 1, result: 'failed', rows };
    w.rows = [
      { tab: `${local}:w/t/panel`, seat: OP_ORGAN, result: 'waiting', detail: 'acting-unhealthy' },
      { tab: `${local}:w/t/live`, seat: 'HAND-2', result: 'updated', detail: 'verified' },
      ...rows,
    ];
    if (state === 'ready') {
      // Even a minority failure must be visible when a live tab actually refused migration.
      const peer = randomUUID();
      const ok = { tab: `${peer}:*`, seat: '', result: 'updated' as const, detail: 'verified' };
      w.remote[peer] = { attempts: 1, result: 'updated', rows: [ok], requested: 0 };
      w.rows.push(ok);
    }
    fileWaveIo(root).write(w);
    const closed: number[] = [];
    await runUpdateAllStep('report', {
      input: { launch: 'cli' }, wave: fileWaveIo(root), now: () => now, runId,
      liveActor: () => null, deps: () => { throw new Error('report must not restart migration'); },
      rail: { open: () => { throw new Error('already open'); }, close: (_, __, r) => { closed.push(r.rc); } },
      incidents: { raise: (i, at) => raise(io, i, at), resolve: (key, m, at) => resolve(io, key, m, at) },
      retiredSeats: () => retiredSeats(`org:\n  seats:\n    ${OP_ORGAN}: null\n`),
      registry: () => {
        if (state === 'unreadable') throw new Error('ledger unavailable');
        return resolveFacts({ actors: null, ledger: null, policy: { hosts: {
          [remote]: state === 'retired' ? { state } : { registryHealth: state },
        } } });
      },
    });
    const saved = fileWaveIo(root).read()!;
    const cli = renderUpdateAllWave(saved, { outcome: 'ok' }, root);
    expect(closed).toEqual([cli.rc]);
    expect(saved.lock).toBeNull();
    expect(readIncidents(io).filter(i => i.key === remoteUpdateIncidentKey(remote) && i.state !== 'resolved')).toHaveLength(1);
    return { ...cli, saved, history: readUpdateAllWaveHistory(root, 1) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

for (const state of ['down', 'retired'] as const) {
  test(`installed wave with retired panel and ${state} host preserves live-seat failures and its incident`, async () => {
    const { rc, stdout, saved, history } = await replay(state);
    const retired = state === 'retired';
    expect(rc).toBe(retired ? 0 : 1);
    expect(saved.phase).toBe(retired ? 'done' : 'failed');
    const remoteResult = retired ? 'skipped-unreachable' : 'failed';
    expect(saved.rows.map(r => r.result)).toEqual(['skipped-unreachable', 'updated', remoteResult, remoteResult]);
    expect(stdout).toContain(retired ? 'Done: migrated 1 · waiting 0 · unreachable 0' : 'migration refused');
    expect(history[0]?.rows.map(r => r.ok)).toEqual([true, true, retired, retired]);
  });
}

test('a live failed seat, missing registry evidence or an independent run failure still fails the rail', async () => {
  for (const state of ['ready', 'unreadable'] as const) {
    const { rc, saved } = await replay(state);
    expect(rc).toBe(1);
    expect(saved.rows.find(r => r.seat === 'HAND-1')?.result).toBe('failed');
  }
  expect((await replay('down', 'install-failed')).rc).toBe(1);
});

test('policy rejects ready, unknown and malformed health entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'update-policy-'));
  try {
    const path = join(root, 'policy.yaml');
    writeFileSync(path, 'unreachable_host_health: [ready, unknown, null, down, down, bogus]');
    expect(loadUpdateAllPolicy(path).unreachableHostHealth).toEqual(['down']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
