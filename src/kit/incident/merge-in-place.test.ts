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
    // One opening row; all repeat detections live in one counter.
    expect(rowCount(io, input.key)).toBe(1);
  });

  test('a new detector and sharper severity persist in the counter without notes', () => {
    const io = mkIo();
    raise(io, input, new Date(T0));
    for (let i = 1; i <= 3; i++) raise(io, input, new Date(T0 + i * 1_000)); // count 2 · 3 = counted only · 4 = checkpoint row
    expect(rowCount(io, input.key)).toBe(1);
    raise(io, { ...input, by: 'OTHER-DETECTOR' }, new Date(T0 + 5_000));
    expect(rowCount(io, input.key)).toBe(1);
    raise(io, { ...input, severity: 'P0' }, new Date(T0 + 6_000));
    expect(rowCount(io, input.key)).toBe(1);
    const inc = readIncidents(io)[0]!;
    expect(inc.meta.detectors).toEqual(['RUN-DOCTOR', 'OTHER-DETECTOR']);
    expect(inc.meta.severity).toBe('P0');
    expect(inc.meta.count).toBe(6);
  });

  test('a quiet gap updates the counter episode without notes', () => {
    const io = mkIo();
    raise(io, input, new Date(T0));
    for (let i = 1; i <= 3; i++) raise(io, input, new Date(T0 + i * 1_000));
    const before = rowCount(io, input.key);
    const back = T0 + (io.policy.merge.episodeGapMin + 1) * 60_000;
    raise(io, input, new Date(back));
    expect(rowCount(io, input.key)).toBe(before);
    expect(readIncidents(io)[0]!.meta.episode).toBe(2);
    raise(io, input, new Date(back + 1_000));
    expect(rowCount(io, input.key)).toBe(before);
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

  const flooded = (io: IncidentIo, by: string, key: string, at: number) => { expect(raise(io, { ...input, key, by }, new Date(at)).outcome).toBe('flooded'); };
  const rollUp = (io: IncidentIo, by: string) => readIncidents(io).find(i => i.key === `flood:${by}` && i.state !== 'resolved')!.meta;
  const fill = (io: IncidentIo, by: string, at = T0) => { for (let i = 0; i < 12; i++) { raise(io, { ...input, key: `rail-failed:${i}`, by }, new Date(at + i)); raise(io, { ...input, key: `rail-failed:${i}`, by }, new Date(at + i)); } };

  test('an open roll-up goes on counting after a quiet month in which other cases were written', () => {
    const io = mkIo(); const by = 'rail'; const later = T0 + 30 * 24 * 3_600_000;
    fill(io, by);
    for (let i = 0; i < 5; i++) flooded(io, by, `rail-failed:more-${i}`, T0 + 1_000 + i);
    raise(io, { ...input, key: 'other:x' }, new Date(later)); raise(io, { ...input, key: 'other:x' }, new Date(later + 1_000)); // a counted repeat rewrites the tally file
    expect(rollUp(io, by).folded?.kinds).toEqual({ 'rail-failed': 5 });
    fill(io, by, later + 1_500);
    flooded(io, by, 'rail-failed:again', later + 2_000);
    expect(rollUp(io, by).folded?.kinds).toEqual({ 'rail-failed': 6 });
    expect(rollUp(io, by).count).toBe(6);
  });

  test('every folded kind and its count is on the row, with long names too', () => {
    const io = mkIo(); const by = 'rail'; fill(io, by);
    const kinds = Array.from({ length: io.policy.flood.openKindsPerDetectorMax - 1 }, (_, i) => `${'abcdefghijklmnopqrstuvwxyz'[i]}${'-very-long-name-of-a-kind'.repeat(4)}`);
    for (const k of kinds) expect(raise(io, { ...input, key: `${k}:first`, by }, new Date(T0 + 100)).outcome).toBe('opened');
    kinds.forEach((k, i) => { for (let n = 0; n <= i; n++) flooded(io, by, `${k}:n${n}`, T0 + 1_000 + i); });
    flooded(io, by, `rail-failed:${'x'.repeat(100)}`, T0 + 2_000);
    const { detail, folded } = rollUp(io, by);
    kinds.forEach((k, i) => { expect(folded?.kinds[k]).toBe(i + 1); expect(detail).toContain(`${k.slice(0, 47)}… ${i + 1}`); });
    expect(detail).toContain('rail-failed 1');
    expect(detail.length).toBeLessThan(2_000);
  });

  test('two long kinds that differ only at the end stay apart on the row', () => {
    const io = mkIo(); const by = 'rail'; fill(io, by);
    const twins = ['left', 'right'].map(end => `${'same-long-name-'.repeat(5)}${end}`);
    for (const k of twins) raise(io, { ...input, key: `${k}:first`, by }, new Date(T0 + 100));
    flooded(io, by, `${twins[0]}:a`, T0 + 1_000); flooded(io, by, `${twins[1]}:a`, T0 + 1_001); flooded(io, by, `${twins[1]}:b`, T0 + 1_002);
    expect(rollUp(io, by).detail).toContain(`${twins[0]} 1`);
    expect(rollUp(io, by).detail).toContain(`${twins[1]} 2`);
  });
});

test('a counter write failure refuses the merge and a retry preserves the count', () => {
  const io = mkIo();
  expect(raise(io, input, new Date(T0)).outcome).toBe('opened');
  const target = join(io.stateRoot, 'incidents', `${io.policy.domain}.tally.json`);
  mkdirSync(`${target}.${process.pid}.tmp`);
  expect(raise(io, input, new Date(T0 + 1000)).outcome).toBe('refused');
  rmSync(`${target}.${process.pid}.tmp`, { recursive: true });
  expect(raise(io, input, new Date(T0 + 1000)).outcome).toBe('merged');
  expect(readIncidents(io)[0]!.meta.count).toBe(2);
  expect(rowCount(io, input.key)).toBe(1);
});
