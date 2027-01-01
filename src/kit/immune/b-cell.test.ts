import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { designAntibody, writeAntibodyGoals, type TreatmentCase } from './b-cell.js';
import { landAntibody, maturationHistory, readMemory, recordMemory } from './memory-ledger.js';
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
  test('repeated antigen detections register one unowned GUARDIAN repair cell', () => {
    const result = designAntibody(input);
    const cells = new Map<string, Record<string, unknown>>();
    const board = { has: (id: string) => cells.has(id), add: (cell: Record<string, unknown>) => cells.set(String(cell.id), cell) };
    const path = join(mkdtempSync(join(tmpdir(), 'antibody-cell-')), 'goals.json');
    writeAntibodyGoals(result.goals, path, () => undefined, result.repairCell, board);
    writeAntibodyGoals(result.goals, path, () => undefined, result.repairCell, board);
    expect(cells.size).toBe(1);
    const cell = [...cells.values()][0]!;
    expect(cell.title).toBe('항체 = 구조 수리 칸 자동');
    expect(cell.body).toContain('liaison-map organ: GUARDIAN');
    expect('owner' in cell).toBe(false);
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
  test('mutated signature recurrence after antibody landing emits maturation job, two-stage b-memory history, and third-recurrence HITL bundle', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'b-memory-'));
    const mutated: AntigenSignature = { ...signature, cause: 'stalled', target: '2' };
    const seed = designAntibody(input).events[0]!.meta.memory;
    recordMemory(seed, stateRoot);
    recordMemory(landAntibody(seed, '2026-12-09T06:00:00.000Z'), stateRoot);
    const recur = (day: number): ReturnType<typeof designAntibody> => {
      const at = `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`;
      const failure: TreatmentCase = { eventId: `fail-${day}`, signature: mutated, at, evidence: `antibody failed ${day}` };
      return designAntibody({ signature: mutated, why: 'Mutated queue loss', cases7d: [failure], bMemory: readMemory(stateRoot), now: at, policy });
    };
    const stage1 = recur(10);
    expect(stage1.goals).toHaveLength(1);
    expect(stage1.goals[0]!.goal).toContain(seed.body.goalId as string);
    expect(stage1.goals[0]!.goal).toContain('antibody failed 10');
    expect(stage1.goals[0]!.goal).toContain('Previous antibody recipe');
    const row1 = stage1.events[0]!.meta.memory;
    expect(row1.body.variantOf).toBe('queue:lost-car:unloaded');
    expect(maturationHistory(row1).map(step => [step.stage, step.previousGoalId])).toEqual([[1, seed.body.goalId as string]]);
    recordMemory(row1, stateRoot);
    recordMemory(landAntibody(row1, '2026-12-10T12:00:00.000Z'), stateRoot);
    const row2 = recur(11).events[0]!.meta.memory;
    expect(maturationHistory(row2).map(step => step.stage)).toEqual([1, 2]);
    expect(maturationHistory(row2).map(step => step.failureEvidence[0]?.evidence)).toEqual(['antibody failed 10', 'antibody failed 11']);
    recordMemory(row2, stateRoot);
    recordMemory(landAntibody(row2, '2026-12-11T12:00:00.000Z'), stateRoot);
    const row3 = recur(12).events[0]!.meta.memory;
    recordMemory(row3, stateRoot);
    recordMemory(landAntibody(row3, '2026-12-12T12:00:00.000Z'), stateRoot);
    const exhausted = recur(13);
    expect(exhausted.goals).toHaveLength(0);
    expect(exhausted.hitlCandidate).toBe(true);
    expect(exhausted.hitl?.status).toBe('hitl');
    expect(exhausted.hitl?.reason).toBe('antibody-maturity-exhausted');
    expect(exhausted.hitl?.previousGoalId).toBe(row3.body.goalId as string);
    expect(exhausted.hitl?.failureEvidence.map(c => c.evidence)).toEqual(['antibody failed 13']);
    expect(exhausted.hitl?.history.map(step => step.stage)).toEqual([1, 2, 3]);
    expect(exhausted.hitl?.recipe).toBeTruthy();
    expect(exhausted.hitl?.nextAction).toContain('lesson-to-check');
  });
  test('unrelated antigens and open lineages keep the fresh-antigen result', () => {
    const seed = designAntibody(input).events[0]!.meta.memory;
    const landed = { ...seed, at: '2026-12-08T12:00:00.000Z', body: { ...seed.body, status: 'landed' } };
    const other: AntigenSignature = { ...signature, antigen: 'other-car', cause: 'stalled' };
    const one = [{ eventId: 'x', signature: other, at: now, evidence: 'x' }];
    expect(designAntibody({ ...input, signature: other, cases7d: one, bMemory: [landed] })).toEqual({ goals: [], events: [], hitlCandidate: false });
    const variant: AntigenSignature = { ...signature, cause: 'stalled' };
    const vcases = [1, 2, 3].map(n => ({ eventId: `v${n}`, signature: variant, at: `2026-12-0${n + 5}T00:00:00.000Z`, evidence: `v ${n}` }));
    const fresh = designAntibody({ ...input, signature: variant, cases7d: vcases, bMemory: [seed] });
    expect(fresh.goals).toHaveLength(1);
    expect(fresh.events[0]!.meta.memory.body.stage).toBe(0);
    expect(designAntibody({ ...input, signature: variant, cases7d: vcases.slice(0, 1), bMemory: [seed] })).toEqual({ goals: [], events: [], hitlCandidate: false });
  });
});
