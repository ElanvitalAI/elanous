// kit/dispatch — DSP-DISPATCHER (대표 11-30 10:0x). Literal expectations (OPS-RULES 11): the shipped three files read as one table.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { lintPack } from '../resource-facts/llm-accounts.js';
import { dispatchKindsFor, dispatchTableLines, isAssigner, lintDispatch, loadDispatchPolicy, parseDispatchPolicy, pickWorker, pickWorkerByMix, workerKindOf } from './index.js';

const repo = resolve(import.meta.dir, '../../..');
const shipped = () => {
  const { policy, errors } = loadDispatchPolicy();
  expect(errors).toEqual([]);
  return policy!;
};

test('shipped dispatch.yaml: DSP is the only assigner · TC answers how, never who · four worker kinds (ta-run reserved)', () => {
  const p = shipped();
  expect(p.assigners).toEqual(['DSP']);
  expect(p.techResponder).toBe('TC');
  expect([isAssigner('DSP', p), isAssigner('TC', p), isAssigner('OP', p)]).toEqual([true, false, false]);
  expect(p.kinds.map(k => `${k.id}:${k.status}`)).toEqual(['claude-hand:active', 'hand-tab:active', 'remote-hand:active', 'ta-run:reserved']);
  expect(p.route).toEqual({ hard: ['claude-hand', 'hand-tab', 'remote-hand'], medium: ['hand-tab', 'remote-hand', 'claude-hand'], easy: ['hand-tab', 'remote-hand'] });
  expect(p.boundaries).toEqual({ cells_short: 'BRD', workers_short: 'GUARDIAN', tech_block: 'TC', run_failed: 'RUN-DOCTOR', landing: 'TRAIN-MANAGER' });
});

test('one table: dispatch.yaml ⊕ llm-accounts hand_models.tiers ⊕ claude-hands route agree (no lint problem)', () => {
  const pack = lintPack(parse(readFileSync(join(repo, 'graphs/policies/llm-accounts.yaml'), 'utf8'))).pack!;
  const claude = loadClaudeHandsPolicy();
  const llmTiers = pack.handModels!.tiers;
  expect(lintDispatch(shipped(), { llmTiers, claudeTiers: claude.route.tiers })).toEqual([]);
  expect(lintDispatch(shipped(), { llmTiers, claudeTiers: [] })).toEqual(['route.tiers.hard: claude-hand is first but claude-hands.yaml route.tiers does not list hard']);
  const lines = dispatchTableLines(shipped(), { llmTiers, claudeModel: 'claude/opus' });
  expect(lines[0]).toBe('hard\tclaude-hand(claude/opus) → hand-tab(terra>glm>luna>or-glm) → remote-hand(terra>glm>luna>or-glm)');
  expect(lines[2]).toBe('easy\thand-tab(glm-flash>or-glm-flash>glm>or-glm) → remote-hand(glm-flash>or-glm-flash>glm>or-glm)');
});

test('workerKindOf: registry runtime ⊕ host → kind · claude-code anywhere = claude-hand · unknown runtime / reserved = none', () => {
  const p = shipped();
  expect(workerKindOf({ runtime: 'eln', host: null }, p, 'hq-host')).toBe('hand-tab');
  expect(workerKindOf({ runtime: 'codex', host: 'hq-host' }, p, 'hq-host')).toBe('hand-tab');
  expect(workerKindOf({ runtime: 'codex', host: 'far-host' }, p, 'hq-host')).toBe('remote-hand');
  expect(workerKindOf({ runtime: 'claude-code', host: 'far-host' }, p, 'hq-host')).toBe('claude-hand');
  expect(workerKindOf({ runtime: 'grok', host: null }, p, 'hq-host')).toBeNull();
  expect(workerKindOf({ runtime: null }, p, 'hq-host')).toBeNull();
});

test('dispatchKindsFor: hard → claude first · easy never Claude · decision → none · a docs dispatch kind keeps Claude out', () => {
  const p = shipped();
  expect(dispatchKindsFor({ id: 'ELS-SERVER-FIX', paths: ['src/els/server.ts'] }, p, ['code'])).toMatchObject({ tier: 'hard', kinds: ['claude-hand', 'hand-tab', 'remote-hand'] });
  expect(dispatchKindsFor({ id: 'DOCS-X', paths: ['docs/a.md'] }, p, ['code'])).toMatchObject({ tier: 'easy', kinds: ['hand-tab', 'remote-hand'] });
  expect(dispatchKindsFor({ id: 'PICK-ONE', paths: [], dispatchKind: 'decision' }, p, ['code'])).toMatchObject({ kinds: [] });
  expect(dispatchKindsFor({ id: 'ELS-SERVER-DOC', paths: ['src/els/server.ts'], dispatchKind: 'docs' }, p, ['code']).kinds).toEqual(['hand-tab', 'remote-hand']);
  // no idle worker of a routed kind → guardian (grow the pool) · nothing routable → BRD (board supply)
  expect(pickWorker({ id: 'ELS-SERVER-FIX', paths: ['src/els/server.ts'] }, [{ seat: 'HAND-09', kind: 'remote-hand' }], p, ['code'])).toMatchObject({ seat: 'HAND-09', kind: 'remote-hand' });
  expect(pickWorker({ id: 'ELS-SERVER-FIX', paths: ['src/els/server.ts'] }, [], p, ['code'])).toMatchObject({ seat: null, to: 'GUARDIAN' });
  expect(pickWorker({ id: 'PICK-ONE', paths: [], dispatchKind: 'decision' }, [{ seat: 'HAND-01', kind: 'hand-tab' }], p, ['code'])).toMatchObject({ seat: null, to: 'BRD' });
});

test('refusals: TC as an assigner · a reserved kind routed · an unknown tier · a missing boundary', () => {
  const doc = parse(readFileSync(join(repo, 'graphs/policies/dispatch.yaml'), 'utf8')) as Record<string, unknown>;
  expect(parseDispatchPolicy({ ...doc, assigners: ['DSP', 'TC'] }).errors).toContain('tech_responder: TC must not be an assigner (TC answers how, DSP assigns)');
  const route = doc.route as { tiers: Record<string, string[]> };
  expect(parseDispatchPolicy({ ...doc, route: { ...route, tiers: { ...route.tiers, easy: ['ta-run'] } } }).errors).toEqual(['route.tiers.easy: ta-run is reserved — never routed']);
  expect(parseDispatchPolicy({ ...doc, route: { ...route, tiers: { ...route.tiers, trivial: ['hand-tab'] } } }).errors).toEqual(['route.tiers.trivial: unknown tier (hard | medium | easy)']);
  expect(parseDispatchPolicy({ ...doc, boundaries: { ...(doc.boundaries as object), landing: undefined } }).errors).toEqual(['boundaries.landing: an address']);
  expect(loadDispatchPolicy('/nonexistent/dispatch.yaml')).toEqual({ policy: null, errors: ['dispatch policy missing: /nonexistent/dispatch.yaml'] });
});

test('shipped dispatch.yaml mix weights parse and pickWorkerByMix balances by deficit', () => {
  const p = shipped();
  expect(p.mix).toEqual({
    minSamples: 3,
    revertPenalty: 0.4,
    reviewFindingPenalty: 0.15,
    floorWeight: 5,
    weights: {
      hard: { 'claude-hand': 60, 'hand-tab': 25, 'remote-hand': 15 },
      medium: { 'hand-tab': 50, 'remote-hand': 30, 'claude-hand': 20 },
      easy: { 'hand-tab': 65, 'remote-hand': 35 },
    },
  });
  const idle = [
    { seat: 'SIM-H1', kind: 'claude-hand' },
    { seat: 'SIM-H2', kind: 'hand-tab' },
    { seat: 'SIM-H3', kind: 'remote-hand' },
  ];
  const hardCell = { id: 'SIM-ELS-FIX', paths: ['src/els/server.ts'] };
  // Fresh history: highest share (claude-hand 60%) wins.
  expect(pickWorkerByMix(hardCell, idle, p, ['code'], {})).toMatchObject({ seat: 'SIM-H1', kind: 'claude-hand', tier: 'hard' });
  // After claude-hand took 4/4 (100% vs 60% target), hand-tab (0% vs 25%) has the largest deficit.
  expect(pickWorkerByMix(hardCell, idle, p, ['code'], { 'claude-hand': 4, 'hand-tab': 0, 'remote-hand': 0 })).toMatchObject({ seat: 'SIM-H2', kind: 'hand-tab', tier: 'hard' });
  // Refusals: wrong sum or unrouted kind in mix.weights.
  const doc = parse(readFileSync(join(repo, 'graphs/policies/dispatch.yaml'), 'utf8')) as Record<string, unknown>;
  const mix = doc.mix as { weights: Record<string, Record<string, number>> };
  expect(parseDispatchPolicy({ ...doc, mix: { ...mix, weights: { ...mix.weights, easy: { 'hand-tab': 50, 'remote-hand': 40 } } } }).errors)
    .toContain('mix.weights.easy: weights must sum to 100 (got 90)');
  expect(parseDispatchPolicy({ ...doc, mix: { ...mix, weights: { ...mix.weights, easy: { 'claude-hand': 50, 'hand-tab': 30, 'remote-hand': 20 } } } }).errors)
    .toContain('mix.weights.easy.claude-hand: not in route.tiers.easy');
});
