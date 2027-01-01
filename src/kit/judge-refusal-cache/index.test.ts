// JUDGE-SIGN-BUDGET-REFUSAL-CACHE — the kit (key · ledger · decision) ⊕ C3 settlement gaps. Expectations are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settlementGaps, type GoalContract } from '../goal-contract/index.js';
import {
  appendRefusalCache, changedParts, emptyRefusalCacheStats, foldRefusalCache, greenCame, readRefusalCache, REFUSAL_CACHE_FILE, refusalCarryLine, refusalDecision, refusalKey, refusalRank, refusalUnsure, scenesByPr,
  type RefusalKeyInput,
} from './index.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const H = 'a'.repeat(40);
const base: RefusalKeyInput = {
  cell: { id: 'C-1', status: 'yellow', evidence: '#100 merged', doneCriterion: 'scene passes', contract: { core: [] } },
  prs: [100], facts: new Map([[100, { pr: 100, merged: true, landedHead: H, reviewCoreClear: false }]]),
  scenes: () => [], rules: 'r1',
};

describe('refusalKey — one input class per part', () => {
  test('same inputs → same key · each class moves its own part', () => {
    const k = refusalKey(base);
    expect(refusalKey({ ...base }).key).toBe(k.key);
    const head = refusalKey({ ...base, facts: new Map([[100, { pr: 100, merged: true, landedHead: 'b'.repeat(40), reviewCoreClear: false }]]) });
    expect(changedParts(k.parts, head.parts)).toEqual(['head', 'receipt']);
    const review = refusalKey({ ...base, facts: new Map([[100, { pr: 100, merged: true, landedHead: H, reviewCoreClear: true }]]) });
    expect(changedParts(k.parts, review.parts)).toEqual(['receipt']);
    const line = refusalKey({ ...base, cell: { ...base.cell, evidence: '#100 merged\nE4 sim receipt — x' } });
    expect(changedParts(k.parts, line.parts)).toEqual(['receipt']);
    const scene = refusalKey({ ...base, scenes: pr => (pr === 100 ? ['100-aaaaaaaaaaaa-s1-X'] : []) });
    expect(changedParts(k.parts, scene.parts)).toEqual(['scene']);
    const contract = refusalKey({ ...base, cell: { ...base.cell, contract: { core: [{ id: 'C1' }] } } });
    expect(changedParts(k.parts, contract.parts)).toEqual(['contract']);
    expect(changedParts(k.parts, refusalKey({ ...base, rules: 'r2' }).parts)).toEqual(['contract']);
    expect(refusalKey({ ...base, cell: { ...base.cell, id: 'C-2' } }).key).not.toBe(k.key);
  });
  test('scene ids are order-free and bound by «<pr>-<head12>» only', () => {
    const idx = scenesByPr(['100-aaaaaaaaaaaa-s2-X', 'main-bbbbbbbbbbbb-s1-X', '100-aaaaaaaaaaaa-s1-X', '7-cccccccccccc-s1-Y', 'junk']);
    expect([...idx.keys()].sort((a, b) => a - b)).toEqual([7, 100]);
    const a = refusalKey({ ...base, scenes: () => ['100-aaaaaaaaaaaa-s2-X', '100-aaaaaaaaaaaa-s1-X'] });
    const b = refusalKey({ ...base, scenes: () => ['100-aaaaaaaaaaaa-s1-X', '100-aaaaaaaaaaaa-s2-X'] });
    expect(a.key).toBe(b.key);
  });
});

describe('the ledger and the decision', () => {
  test('one line per row · newest per cell wins · torn lines and the rotated file read', () => {
    const home = mkdtempSync(join(tmpdir(), 'refusal-cache-')); dirs.push(home);
    const k = refusalKey(base);
    expect(appendRefusalCache(home, { cell: 'C-1', key: 'old', parts: k.parts, why: 'Complete core', at: '2026-12-16T00:00:00.000Z' })).toBe(true);
    appendFileSync(join(home, REFUSAL_CACHE_FILE), '{"cell":"C-1","key":\n');
    expect(appendRefusalCache(home, { cell: 'C-1', key: k.key, parts: k.parts, why: 'Complete review_core — missing r1 core review clear on #100@aaaaaaaaaaaa', at: '2026-12-16T00:30:00.000Z' })).toBe(true);
    appendFileSync(`${join(home, REFUSAL_CACHE_FILE)}.1`, `${JSON.stringify({ cell: 'C-9', key: 'k9', parts: k.parts, why: 'w', at: '2026-12-15T00:00:00.000Z' })}\n`);
    const rows = readRefusalCache(home);
    expect(rows.get('C-1')?.key).toBe(k.key);
    expect(rows.get('C-9')?.why).toBe('w');
    expect(foldRefusalCache([{ cell: 'x' }, null, 3]).size).toBe(0);
  });
  test('carry · aged · changed · fresh — and the cache off', () => {
    const row = { cell: 'C-1', key: 'K', parts: refusalKey(base).parts, why: 'w', at: '2026-12-16T00:00:00.000Z' };
    const at = Date.parse(row.at); const hour = 3_600_000;
    expect(refusalDecision(row, 'K', at + hour, 2 * hour)).toBe('carry');
    expect(refusalDecision(row, 'K', at + 2 * hour, 2 * hour)).toBe('aged');
    expect(refusalDecision(row, 'K2', at + hour, 2 * hour)).toBe('changed');
    expect(refusalDecision(undefined, 'K', at, 2 * hour)).toBe('fresh');
    expect(refusalDecision(row, 'K', at + hour, 0)).toBe('fresh');
    expect([refusalRank('fresh'), refusalRank('changed'), refusalRank('aged'), refusalRank('carry')]).toEqual([0, 0, 1, 2]);
  });
  test('how a green came: first · moved with its input class · unread · aged · kept', () => {
    const k = refusalKey(base); const at = Date.parse('2026-12-30T00:00:00.000Z'); const min = 60_000;
    const row = { cell: 'C-1', key: k.key, parts: k.parts, why: 'w', at: new Date(at).toISOString() };
    const moved = refusalKey({ ...base, scenes: () => ['100-aaaaaaaaaaaa-s1-X'] });
    expect(greenCame('fresh', undefined, k, at)).toEqual({ how: 'first' });
    expect(greenCame('changed', row, moved, at + 30 * min)).toEqual({ how: 'moved', parts: ['scene'], refusedMin: 30 });
    expect(greenCame('changed', row, k, at + 30 * min)).toEqual({ how: 'unread', refusedMin: 30 });
    expect(greenCame('aged', { ...row, wait: 'review' }, k, at + 200 * min)).toEqual({ how: 'aged', refusedMin: 200, wait: 'review' });
    expect(greenCame('carry', { ...row, unsure: true }, k, at + min)).toEqual({ how: 'kept', refusedMin: 1, unsure: true });
    expect(emptyRefusalCacheStats(180).greens).toEqual({ first: 0, moved: 0, unread: 0, aged: 0, kept: 0 });
  });
  test('«could not find out» is its own field: written only when true, read back, old rows have none', () => {
    const notSeen = 'the reader does not see it measured';
    expect(refusalUnsure({ wait: 'live-unknown', notSeen })).toBe(true);
    expect(refusalUnsure({ answers: ['by reader', notSeen], notSeen })).toBe(true);
    expect(refusalUnsure({ wait: 'review', answers: ['by reader', 'no quoted check line (3/3)'], notSeen })).toBe(false);
    expect(refusalUnsure({ wait: 'live-proof', notSeen })).toBe(false);
    const home = mkdtempSync(join(tmpdir(), 'refusal-unsure-')); dirs.push(home);
    const k = refusalKey(base);
    expect(appendRefusalCache(home, { cell: 'C-1', key: k.key, parts: k.parts, why: 'w', unsure: true, at: '2026-12-30T00:00:00.000Z' })).toBe(true);
    expect(appendRefusalCache(home, { cell: 'C-2', key: k.key, parts: k.parts, why: 'w', at: '2026-12-30T00:00:00.000Z' })).toBe(true);
    const rows = readRefusalCache(home);
    expect(rows.get('C-1')?.unsure).toBe(true);
    expect('unsure' in rows.get('C-2')!).toBe(false);
    expect(foldRefusalCache([{ cell: 'C-3', key: 'k', parts: k.parts, why: 'w', unsure: 'yes', at: '2026-12-30T00:00:00.000Z' }]).get('C-3')?.unsure).toBeUndefined();
  });
  test('the KPI line suffix', () => {
    expect(refusalCarryLine({ carried: 200, oldestCarriedMin: 35 })).toBe(' · refusals carried 200 (oldest 35 min)');
    expect(refusalCarryLine({ carried: 0, oldestCarriedMin: null })).toBe(' · refusals carried 0');
    expect(refusalCarryLine(undefined)).toBe('');
  });
});

describe('C3 — settlementGaps names the items behind a slot', () => {
  const sim = (ref: string) => ({ kind: 'sim' as const, ref, status: 'exists' as const });
  const contract: GoalContract = {
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'a', security4: 'none', proof: sim('supervisors/A') }, { id: 'C2', claim: 'b', security4: 'none', proof: { kind: 'test', ref: 'src/b.test.ts', status: 'exists' } }],
    edges: [{ id: 'E1', case: 'e', expect: 'fixed', proof: sim('supervisors/E') }],
    universe: [{ id: 'U1', universe: 'test', event: 'u', proof: { kind: 'synthetic', ref: 'bun test src/u.test.ts', status: 'exists' } }],
  };
  const none = { passedProofs: new Set<string>() };
  test('core · sim · edges · universe · review_core · security', () => {
    expect(settlementGaps(contract, { passedProofs: new Set(['sim:supervisors/A']), passedSceneRows: new Set(['C1']) }, 'core')).toEqual(['C2 test src/b.test.ts']);
    expect(settlementGaps(contract, { passedProofs: new Set(['sim:supervisors/A']) }, 'core')).toEqual(['C1 sim supervisors/A', 'C2 test src/b.test.ts']);
    expect(settlementGaps(contract, none, 'sim')).toEqual(['C1 sim supervisors/A scene receipt', 'E1 sim supervisors/E scene receipt']);
    expect(settlementGaps(contract, none, 'edges')).toEqual(['E1 sim supervisors/E']);
    expect(settlementGaps(contract, none, 'universe')).toEqual(['U1 synthetic bun test src/u.test.ts test receipt']);
    expect(settlementGaps(contract, none, 'review_core')).toEqual(['r1 core review clear']);
    expect(settlementGaps(contract, none, 'security')).toEqual(['security review clear']);
  });
  test('empty blocks say what is absent', () => {
    expect(settlementGaps({ ...contract, core: [] }, none, 'core')).toEqual(['no core row']);
    expect(settlementGaps({ ...contract, sim: undefined }, none, 'sim')).toEqual(['no sim device']);
    expect(settlementGaps({ ...contract, edges: [], edges_none_reason: 'docs' }, none, 'edges')).toEqual(['edges_none_reason set — no edge proof']);
    expect(settlementGaps({ ...contract, universe: [] }, none, 'universe')).toEqual(['no universe row']);
  });
});
