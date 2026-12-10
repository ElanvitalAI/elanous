import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { designAntibody, writeAntibodyGoals } from './b-cell.js';
import type { AntigenSignature } from './types.js';

const signature: AntigenSignature = { zone: 'queue', antigen: 'lost-car', cause: 'unloaded', target: '1' };
const policy = parse(readFileSync('graphs/policies/immune-antibody.yaml', 'utf8'));
const now = '2026-12-09T00:00:00.000Z';
const cases7d = [1, 2, 3].map(n => ({ eventId: String(n), signature, at: `2026-12-0${n + 5}T00:00:00.000Z`, evidence: `receipt ${n}` }));
const input = { signature, why: 'Repeated queue loss', cases7d, bMemory: [], now, policy };

describe('antibody design', () => {
  test('three treatments produce one fleet goal and one memory seed', () => {
    const result = designAntibody(input);
    expect(result.goals).toHaveLength(1);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]?.meta.memory.kind).toBe('b-memory');
    expect(result.goals[0]?.goal).toContain('No shadow mode');
    expect(result.goals[0]?.goal).toContain('CONTRACT');
  });
  test('writes fleet JSON and returns a safely quoted command without launching', () => {
    const goals = designAntibody(input).goals;
    const path = join(mkdtempSync(join(tmpdir(), "antibody-'")), 'goals.json');
    const command = writeAntibodyGoals(goals, path, (file, data) => writeFileSync(file, data));
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(goals);
    expect(command).toBe(`eln fleet batch --goals-file '${path.replace(/'/g, "'\\''")}'`);
  });
  test('uses the configured treatment threshold', () => {
    expect(designAntibody({ ...input, policy: { ...policy, antibody: { ...policy.antibody, treatments_min: 4 } } }).goals).toHaveLength(0);
  });
  test('deduplicates open antibodies and matures only after landing and recurrence', () => {
    const first = designAntibody(input);
    const seed = first.events[0]!.meta.memory;
    expect(designAntibody({ ...input, bMemory: [seed] }).goals).toHaveLength(0);
    const landed = { ...seed, at: '2026-12-08T12:00:00.000Z', body: { ...seed.body, status: 'landed' } };
    const next = designAntibody({ ...input, cases7d: [...cases7d, { ...cases7d[0]!, eventId: '4', at: now, evidence: 'recurrence proof' }], bMemory: [landed] });
    expect(next.goals).toHaveLength(1);
    expect(next.goals[0]?.goal).toContain('recurrence proof');
    expect(next.goals[0]?.goal).toContain(first.goals[0]!.id);
    expect(next.events[0]?.meta.memory.body.stage).toBe(1);
    const mature = { ...landed, body: { ...landed.body, stage: 3 } };
    expect(designAntibody({ ...input, cases7d: [...cases7d, { ...cases7d[0]!, eventId: '4', at: now }], bMemory: [mature] }).hitlCandidate).toBe(true);
  });
  test('uses each antibody’s latest history state for recurrence and HITL', () => {
    const first = designAntibody(input);
    const open = { ...first.events[0]!.meta.memory, at: '2026-12-08T00:00:00.000Z' };
    const landed = { ...open, at: '2026-12-08T12:00:00.000Z', body: { ...open.body, status: 'landed' } };
    const recurrence = { ...cases7d[0]!, eventId: '4', at: now, evidence: 'recurrence proof' };
    const recurring = { ...input, cases7d: [...cases7d, recurrence] };
    for (const history of [[open, landed], [landed, open]]) {
      const result = designAntibody({ ...recurring, bMemory: history });
      expect(result.events[0]?.meta.memory.body.stage).toBe(1);
      expect(result.goals[0]?.goal).toContain('recurrence proof');
      expect(result.goals[0]?.goal).toContain(first.goals[0]!.id);
      const mature = { ...landed, body: { ...landed.body, stage: 3 } };
      expect(designAntibody({ ...recurring, bMemory: [open, mature] }).hitlCandidate).toBe(true);
    }
    const newerOpen = { ...open, at: '2026-12-08T18:00:00.000Z' };
    expect(designAntibody({ ...recurring, bMemory: [landed, newerOpen] }).goals).toHaveLength(0);
  });
  test('does not count duplicate, stale, future, or unrelated events', () => {
    expect(designAntibody({ ...input, cases7d: [cases7d[0]!, cases7d[0]!, { ...cases7d[1]!, at: '2026-11-01T00:00:00Z' }, { ...cases7d[2]!, signature: { ...signature, cause: 'other' } }] }).goals).toHaveLength(0);
  });
});
