import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, resolve, type IncidentIo } from '../kit/incident/index.js';
import { recordRemoteUpdateIncidents, recordUnidentifiedTabIncidents } from './update-all-incident.js';

const failed = [{ tab: 'hostc:*', seat: '', result: 'failed' as const, detail: 'remote update failed: hostc: remote SSH update transport not configured' },
  { tab: 'hostc:w/t/1', seat: '', result: 'failed' as const, detail: 'remote result unavailable' }];

test('a failed remote host is one RELEASE-ROCKET incident (liaison-map owner) in the real ledger; a re-run merges; the updating run resolves it', () => {
  const root = mkdtempSync(join(tmpdir(), 'update-all-incident-'));
  try {
    const { policy } = loadIncidentPolicy();
    expect(policy).not.toBeNull();
    const io: IncidentIo = { stateRoot: root, policy: policy!, notify: () => {} };
    const door = { raise: (i: Parameters<typeof raise>[1], now: Date) => raise(io, i, now), resolve: (k: string, m: { by: string; why: string }, now: Date) => resolve(io, k, m, now) };
    const t0 = Date.parse('2026-11-30T00:00:00Z');
    expect(recordRemoteUpdateIncidents(failed, door, new Date(t0))).toEqual(['incident els-update-all-remote:hostc opened · owner RELEASE-ROCKET']);
    const second = recordRemoteUpdateIncidents(failed, door, new Date(t0 + 60_000));
    expect(second).toHaveLength(1);
    expect(second[0]).not.toContain('opened');
    const open = readIncidents(io).filter(i => i.key === 'els-update-all-remote:hostc');
    expect(open.map(i => [i.owner, i.state])).toEqual([['RELEASE-ROCKET', 'detected']]);
    expect(recordRemoteUpdateIncidents([{ tab: 'hostc:*', seat: '', result: 'updated', detail: 'ok' }], door, new Date(t0 + 120_000)))
      .toEqual(['incident els-update-all-remote:hostc resolved']);
    expect(readIncidents(io).filter(i => i.key === 'els-update-all-remote:hostc').map(i => i.state)).toEqual(['resolved']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no incident ledger: one line says so, never a silent drop; nothing to do: no line', () => {
  expect(recordRemoteUpdateIncidents(failed, null)).toEqual(['incident ledger unavailable (kit/incident policy.yaml) — remote host failures not raised']);
  expect(recordRemoteUpdateIncidents([{ tab: 'hosta:w/t/1', seat: 'TC', result: 'updated', detail: 'ok' }], null)).toEqual([]);
});

test('unidentified-tab-stale opens once, merges on repeat, dispatches the owner action without executing, and resolves when normalized', () => {
  const root = mkdtempSync(join(tmpdir(), 'update-all-unid-incident-'));
  try {
    const { policy } = loadIncidentPolicy();
    expect(policy).not.toBeNull();
    const io: IncidentIo = { stateRoot: root, policy: policy!, notify: () => {} };
    const door = {
      raise: (i: Parameters<typeof raise>[1], now: Date) => raise(io, i, now),
      resolve: (k: string, m: { by: string; why: string }, now: Date) => resolve(io, k, m, now),
      listOpenKeys: () => readIncidents(io).filter(i => i.state !== 'resolved').map(i => i.key),
    };
    const staleRows = [
      { tab: 'hosta:w/t/unid', seat: '', runtime: 'eln', result: 'skipped' as const, detail: 'unidentified tab — eln TUI with no seat identity on build bbbbbbbbbbbb (desired aaaaaaaaaaaa)' },
      { tab: 'hosta:w/t/codex', seat: 'SIM-C', runtime: 'codex', result: 'skipped' as const, detail: 'codex tab, uses new install on next command' },
    ];
    const t0 = Date.parse('2026-12-01T00:00:00Z');
    const first = recordUnidentifiedTabIncidents(staleRows, door, { now: new Date(t0) });
    expect(first.lines).toEqual(['incident unidentified-tab-stale:hosta:w/t/unid opened · owner RELEASE-ROCKET · action restart-or-cleanup (hosta:w/t/unid)']);
    expect(first.actions.map(a => ({ key: a.incidentKey, owner: a.owner, kind: a.action.kind, executed: a.executed }))).toEqual([
      { key: 'unidentified-tab-stale:hosta:w/t/unid', owner: 'RELEASE-ROCKET', kind: 'restart-or-cleanup', executed: false },
    ]);
    const second = recordUnidentifiedTabIncidents(staleRows, door, { now: new Date(t0 + 60_000) });
    expect(second.lines).toHaveLength(1);
    expect(second.lines[0]).not.toContain('opened');
    const resolved = recordUnidentifiedTabIncidents(
      [{ tab: 'hosta:w/t/unid', seat: 'TC', runtime: 'eln', result: 'updated' as const, detail: 'aaaaaaaaaaaa' }],
      door,
      { now: new Date(t0 + 120_000) },
    );
    expect(resolved.lines).toEqual(['incident unidentified-tab-stale:hosta:w/t/unid resolved']);
    expect(readIncidents(io).filter(i => i.key === 'unidentified-tab-stale:hosta:w/t/unid').map(i => i.state)).toEqual(['resolved']);
    expect(recordUnidentifiedTabIncidents(staleRows, null).lines).toEqual([
      'incident ledger unavailable (kit/incident policy.yaml) — unidentified-tab-stale incidents not raised',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
