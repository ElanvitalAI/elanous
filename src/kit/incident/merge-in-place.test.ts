// WORK-STIMULUS-FLOOD-CAP — repeat detections of an open incident are counted in place (tally), not appended per repeat.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { casePath } from '../case-ledger/index.js';
import { loadIncidentPolicy, parseIncidentPolicy, POLICY_PATH, raise, readIncidents, resolve, type IncidentIo } from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const T0 = Date.parse('2026-12-15T10:00:00.000Z');
function mkIo(): IncidentIo {
  const dir = mkdtempSync(join(tmpdir(), 'incident-merge-in-place-')); dirs.push(dir);
  const { policy } = loadIncidentPolicy();
  if (!policy) throw new Error('incident policy unavailable');
  return { stateRoot: dir, policy };
}
const rowCount = (io: IncidentIo, id: string): number => readFileSync(casePath(io.stateRoot, io.policy.domain), 'utf8').split('\n').filter(l => l.trim() && (JSON.parse(l) as { id: string }).id === id).length;
const input = { key: 'loop-stalled:x', owner: 'TC', severity: 'P2', detail: 'same fault', by: 'RUN-DOCTOR' };

describe('WORK-STIMULUS-FLOOD-CAP · merge in place', () => {
  test('the shipped policy declares merge numbers · a missing section is an error, never a default', () => {
    const { policy } = loadIncidentPolicy();
    expect(policy?.merge).toEqual({ episodeGapMin: 360, checkpointGrowth: 4, tallyKeepH: 168 });
    const text = readFileSync(POLICY_PATH, 'utf8').replace(/\nmerge:\n( {2}.*\n)+/u, '\n');
    expect(parseIncidentPolicy(text).error).toContain('merge.episode_gap_min');
  });

  test('1,000 repeats keep count and lastSeenAt exact in a bounded number of rows', () => {
    const io = mkIo();
    expect(raise(io, input, new Date(T0)).outcome).toBe('opened');
    for (let i = 1; i <= 1_000; i++) expect(raise(io, input, new Date(T0 + i * 1_000)).outcome).toBe('merged');
    const inc = readIncidents(io).find(i => i.key === input.key)!;
    expect(inc.meta.count).toBe(1_001);
    expect(inc.meta.lastSeenAt).toBe(new Date(T0 + 1_000_000).toISOString());
    expect(inc.updatedAt).toBe(new Date(T0 + 1_000_000).toISOString());
    // opened + checkpoints at 4 · 16 · 64 · 256 (growth 4) — never one row per repeat
    expect(rowCount(io, input.key)).toBe(5);
  });

  test('a new detector · a sharper severity are facts the count cannot carry — each still writes its row', () => {
    const io = mkIo();
    raise(io, input, new Date(T0));
    for (let i = 1; i <= 3; i++) raise(io, input, new Date(T0 + i * 1_000)); // count 2 · 3 = counted only · 4 = checkpoint row
    expect(rowCount(io, input.key)).toBe(2);
    raise(io, { ...input, by: 'OTHER-DETECTOR' }, new Date(T0 + 5_000));
    expect(rowCount(io, input.key)).toBe(3);
    raise(io, { ...input, severity: 'P0' }, new Date(T0 + 6_000));
    expect(rowCount(io, input.key)).toBe(4);
    const inc = readIncidents(io)[0]!;
    expect(inc.meta.detectors).toEqual(['RUN-DOCTOR', 'OTHER-DETECTOR']);
    expect(inc.meta.severity).toBe('P0');
    expect(inc.meta.count).toBe(6);
  });

  test('a quiet gap past episode_gap_min writes one episode row · repeats inside the episode do not', () => {
    const io = mkIo();
    raise(io, input, new Date(T0));
    for (let i = 1; i <= 3; i++) raise(io, input, new Date(T0 + i * 1_000));
    const before = rowCount(io, input.key);
    const back = T0 + (io.policy.merge.episodeGapMin + 1) * 60_000;
    raise(io, input, new Date(back));
    expect(rowCount(io, input.key)).toBe(before + 1);
    expect(readIncidents(io)[0]!.meta.episode).toBe(2);
    raise(io, input, new Date(back + 1_000));
    expect(rowCount(io, input.key)).toBe(before + 1);
    expect(readIncidents(io)[0]!.meta.count).toBe(6);
  });

  test('a resolved incident that returns is a new case — the tally never carries a count across cases', () => {
    const io = mkIo();
    raise(io, input, new Date(T0));
    for (let i = 1; i <= 5; i++) raise(io, input, new Date(T0 + i * 1_000));
    expect(resolve(io, input.key, { by: 'TC', why: 'fixed' }, new Date(T0 + 10_000))).not.toBeNull();
    expect(raise(io, input, new Date(T0 + 20_000)).outcome).toBe('opened');
    const inc = readIncidents(io)[0]!;
    expect(inc.state).toBe('detected');
    expect(inc.meta.count).toBe(1);
    expect(inc.meta.lastSeenAt).toBeUndefined();
  });

  test('an old case folded from rows only (no tally file) keeps its row count and continues from it', () => {
    const io = mkIo();
    mkdirSync(join(io.stateRoot, 'cases'), { recursive: true });
    const meta = { kind: 'incident', severity: 'P2', coordinator: 'OP', step: 0, holder: 'TC', deadlineAt: new Date(T0 + 3_600_000).toISOString(), detectors: ['RUN-DOCTOR'], ownerBasis: 'named', count: 57_913, detail: 'old' };
    const line = (r: Record<string, unknown>) => `${JSON.stringify({ schema: 'case-ledger/1', ...r })}\n`;
    writeFileSync(casePath(io.stateRoot, io.policy.domain), line({ id: input.key, domain: io.policy.domain, state: 'detected', at: new Date(T0).toISOString(), subject: 's', owner: 'TC', slaMin: 60, by: 'RUN-DOCTOR', why: 'opened', meta })
      + line({ id: input.key, domain: io.policy.domain, state: 'detected', note: true, at: new Date(T0 + 1_000).toISOString(), by: 'RUN-DOCTOR', why: 'merged', meta: { count: 57_913 } }));
    raise(io, input, new Date(T0 + 2_000));
    expect(readIncidents(io)[0]!.meta.count).toBe(57_914);
    expect(rowCount(io, input.key)).toBe(2); // 57,914 is far below the next checkpoint (4× the last row's count)
  });
});
