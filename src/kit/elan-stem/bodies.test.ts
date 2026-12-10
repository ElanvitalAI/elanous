import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { planBodyLifecycle, type BodyObservation, type BodyPolicy, type Demand } from './bodies.js';

const policy = parse(readFileSync('graphs/elans/hsc-bodies.yaml', 'utf8')) as BodyPolicy;
const now = 1_800_000;
const zero: Demand = { queue: 0, stale: 0, review: 0, must_fix: 0, antigens: 0, zero_since: 0 };
const body = (id: string, kind: BodyObservation['kind'] = 'capsule', changes: Partial<BodyObservation> = {}): BodyObservation => ({ id, kind, host: 'fleet', status: 'idle', reset: 'success', reuse_count: 1, contaminated: false, orphan_minutes: 0, worktree: false, credentials: false, ...changes });
const plan = (observed: BodyObservation[], demand: Demand = zero, at = now) => planBodyLifecycle({ bodies: policy, demand, observed, now: at });

test('plans an immune differentiation for an eligible warm body when three antigens are open', () => {
  const p = plan([body('hq', 'capsule', {host: 'hq'}), body('eligible')], {...zero, antigens: 3});
  expect(p.differentiate).toEqual([{id: 'eligible', kind: 'capsule', lineage: 'immune', recipe: 'patrol-queue'}]);
});

test('each kind warms, differentiates, resets, reuses and retires with residue clearing', () => {
  for (const decl of policy.bodies) {
    expect(plan([], {...zero, queue: 1}).warm.some(w => w.kind === decl.kind)).toBe(true);
    const b = body(decl.kind, decl.kind);
    expect(plan([b], {...zero, antigens: 3}).differentiate).toEqual([{id: decl.kind, kind: decl.kind, lineage: 'immune', recipe: 'patrol-queue'}]);
    expect(plan([{...b, status: 'finished'}]).reset).toEqual([{id: decl.kind, kind: decl.kind, steps: ['clean_worktree', 'revoke_temporary_credentials', 'release_actor']}]);
    expect(plan([b], {...zero, antigens: 3}).differentiate).toHaveLength(1);
    const dirty = {...b, contaminated: true, worktree: true, credentials: true, orphan_minutes: 2};
    expect(plan([dirty]).retire).toEqual([{id: decl.kind, kind: decl.kind, reason: 'contaminated'}]);
    expect(plan([dirty]).residue).toHaveLength(1);
    expect(plan([]).residue).toEqual([]);
    expect(plan([{...b, reuse_count: decl.reuse_max}]).retire[0]?.reason).toBe('reuse-max');
  }
});

test('idle boundary, failed reset, hq exclusion, busy protection and immune reservation', () => {
  const rows = [body('a'), body('b'), body('busy', 'capsule', {status: 'busy'}), body('hq', 'capsule', {host: 'hq'}), body('failed', 'capsule', {reset: 'failed'})];
  expect(plan(rows, zero, now - 1).retire).toEqual([{id: 'failed', kind: 'capsule', reason: 'reset-failed'}]);
  expect(plan(rows).retire).toEqual([{id: 'failed', kind: 'capsule', reason: 'reset-failed'}, {id: 'b', kind: 'capsule', reason: 'idle'}]);
  expect(plan(rows, {...zero, queue: 2}).differentiate).toEqual([{id: 'b', kind: 'capsule', lineage: 'stem', recipe: 'smart-merge'}]);
});

test('refused and unlisted hosts never receive lifecycle commands, including retirement', () => {
  const rejected = [
    body('hq-failed', 'capsule', {host: 'hq', reset: 'failed', worktree: true}),
    body('hq-exhausted', 'capsule', {host: 'hq', reuse_count: policy.bodies[0]!.reuse_max}),
    body('hq-contaminated', 'capsule', {host: 'hq', contaminated: true}),
    body('hq-finished', 'capsule', {host: 'hq', status: 'finished'}),
    body('hq-cold', 'capsule', {host: 'hq', status: 'cold'}),
    body('unknown-failed', 'capsule', {host: 'unknown', reset: 'failed'}),
  ];
  const result = plan([...rejected, body('fleet-failed', 'capsule', {reset: 'failed'})], {...zero, queue: 2, antigens: 3});
  const ids = new Set(rejected.map(row => row.id));
  expect(result.retire).toEqual([{id: 'fleet-failed', kind: 'capsule', reason: 'reset-failed'}]);
  expect(result.reset.filter(row => ids.has(row.id))).toEqual([]);
  expect(result.differentiate.filter(row => ids.has(row.id))).toEqual([]);
  expect(result.warm.flatMap(row => row.existing_ids).filter(id => ids.has(id))).toEqual([]);
  expect(result.residue.map(row => row.id)).toContain('hq-failed');
});

test('dirty and unreset reusable bodies are never assigned', () => {
  const rows = [body('dirty', 'capsule', {worktree: true}), body('unreset', 'capsule', {reset: 'none'}), body('ready')];
  expect(plan(rows, {...zero, antigens: 3}).differentiate.map(d => d.id)).toEqual(['ready']);
  expect(plan(rows).residue.map(d => d.id)).toEqual(['dirty']);
});

test('unavailable bodies still occupy the configured maximum', () => {
  const capsule = policy.bodies.find(b => b.kind === 'capsule')!;
  const rows = Array.from({length: capsule.max}, (_, i) => body(`dirty-${i}`, 'capsule', {worktree: true}));
  expect(plan(rows, {...zero, queue: 10}).warm.some(w => w.kind === 'capsule')).toBe(false);
});

test('cold excess is retired rather than warmed after the idle window', () => {
  const rows = [body('cold-a', 'ta-pod', {status: 'cold'}), body('cold-b', 'ta-pod', {status: 'cold'})];
  const result = plan(rows);
  expect(result.warm.some(w => w.kind === 'ta-pod')).toBe(false);
  expect(result.retire.map(r => r.id)).toEqual(['cold-a', 'cold-b']);
});

test('busy bodies are never retired for failure, exhaustion or contamination', () => {
  const rows = [
    body('failed-busy', 'capsule', { status: 'busy', reset: 'failed' }),
    body('exhausted-busy', 'capsule', { status: 'busy', reuse_count: policy.bodies[0]!.reuse_max }),
    body('contaminated-busy', 'capsule', { status: 'busy', contaminated: true }),
  ];
  expect(plan(rows).retire).toEqual([]);
});

test('warm identifies multiple existing cold bodies separately from new creations', () => {
  const rows = [body('cold-b', 'capsule', {status: 'cold'}), body('cold-a', 'capsule', {status: 'cold'})];
  const entry = plan(rows, {...zero, queue: 4}).warm.find(w => w.kind === 'capsule');
  expect(entry).toEqual({kind: 'capsule', count: 4, existing_ids: ['cold-a', 'cold-b'], create_count: 2, steps: ['checkout', 'dependencies', 'actor']});
});

test('warm plans carry each configured preparation sequence', () => {
  const result = plan([], { ...zero, queue: 1 });
  for (const decl of policy.bodies) {
    expect(result.warm.find(w => w.kind === decl.kind)?.steps).toEqual(decl.warm);
  }
});

test('reserves immune capacity even when every existing body is busy with other work', () => {
  const result = plan([body('busy', 'capsule', {status: 'busy', lineage: 'stem'})]);
  expect(result.warm).toContainEqual({kind: 'capsule', count: 1, existing_ids: [], create_count: 1, steps: ['checkout', 'dependencies', 'actor']});
});
