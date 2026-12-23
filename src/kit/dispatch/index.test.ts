// kit/dispatch — DSP-DISPATCHER (대표 11-30 10:0x). Literal expectations (OPS-RULES 11): the shipped three files read as one table.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadClaudeHandsPolicy } from '../claude-hands/index.js';
import { lintPack } from '../resource-facts/llm-accounts.js';
import { llmPackView, llmRuntimeRoute } from '../resource-facts/llm-pack.js';
import { dispatchKindsFor, dispatchTableLines, isAssigner, lintDispatch, loadDispatchPolicy, parseDispatchPolicy, pickWorker, pickWorkerByMix, workerKindOf } from './index.js';

const repo = resolve(import.meta.dir, '../../..');
// 대표 12-01: codex hands paused until 2026-12-02T16:00+09:00 (llm/hands.yaml runtimes.pause) — the clock is fixed on both sides.
const BEFORE_RESET = Date.parse('2026-12-01T09:00:00+09:00');
const AFTER_RESET = Date.parse('2026-12-08T00:00:01+09:00'); // TERRA-OP-ONLY: codex hands closed until 12-08 (대표 12-01 11:3x)
const shipped = () => {
  const { policy, errors } = loadDispatchPolicy();
  expect(errors).toEqual([]);
  return policy!;
};

test('shipped dispatch.yaml ⊕ llm/hands.yaml runtimes: DSP is the only assigner · TC answers how, never who · six worker kinds (ta-run reserved)', () => {
  const p = shipped();
  expect(p.assigners).toEqual(['DSP']);
  expect(p.techResponder).toBe('TC');
  expect([isAssigner('DSP', p), isAssigner('TC', p), isAssigner('OP', p)]).toEqual([true, false, false]);
  expect(p.kinds.map(k => `${k.id}:${k.status}`)).toEqual(['claude-hand:active', 'agy-hand:active', 'codex-hand:active', 'hand-tab:active', 'remote-hand:active', 'ta-run:reserved']);
  // OR-HANDS-FIRST-CLASS (대표 12-01 17:0x): the eln hand tabs (OpenRouter) right after Claude on hard · first on medium / easy.
  expect(p.route).toEqual({
    hard: ['claude-hand', 'hand-tab', 'remote-hand', 'agy-hand', 'codex-hand'],
    medium: ['hand-tab', 'remote-hand', 'agy-hand', 'claude-hand', 'codex-hand'],
    easy: ['hand-tab', 'remote-hand', 'agy-hand', 'codex-hand'],
  });
  expect(p.routeP0).toEqual({
    hard: ['claude-hand', 'hand-tab', 'remote-hand', 'agy-hand', 'codex-hand'],
    medium: ['claude-hand', 'hand-tab', 'remote-hand', 'agy-hand', 'codex-hand'],
  });
  expect(p.pause ?? []).toEqual([]); // #48711: the shipped subscription supply is open.
  expect(p.boundaries).toEqual({ cells_short: 'BRD', workers_short: 'GUARDIAN', tech_block: 'TC', run_failed: 'RUN-DOCTOR', landing: 'TRAIN-MANAGER' });
});

test('one table: dispatch.yaml ⊕ llm/hands.yaml (tiers · runtimes · claude_code.route) agree (no lint problem)', () => {
  const pack = lintPack(llmPackView('llm-accounts')).pack!;
  const claude = loadClaudeHandsPolicy();
  const llmTiers = pack.handModels!.tiers;
  expect(lintDispatch(shipped(), { llmTiers, claudeTiers: claude.route.tiers })).toEqual([]);
  expect(lintDispatch(shipped(), { llmTiers, claudeTiers: [] })).toEqual(['route.tiers.hard: claude-hand is first but llm/hands.yaml claude_code.route.tiers does not list hard']);
  const lines = dispatchTableLines(shipped(), { llmTiers, claudeModel: 'claude/opus' });
  expect(lines).toHaveLength(Object.keys(shipped().route).length);
  for (const [tier, kinds] of Object.entries(shipped().route)) {
    const models = llmTiers[tier as keyof typeof llmTiers].join('>');
    const entries = kinds.map(kind => `${kind}(${kind === 'claude-hand' ? 'claude/opus' : kind === 'agy-hand' ? 'agy' : models})`);
    expect(lines).toContain(`${tier}\t${entries.join(' → ')}`);
  }
});

test('workerKindOf: registry runtime ⊕ host → kind · claude-code = claude-hand · agy = agy-hand · codex = codex-hand · unknown runtime / reserved = none', () => {
  const p = shipped();
  expect(workerKindOf({ runtime: 'eln', host: null }, p, 'hq-host')).toBe('hand-tab');
  expect(workerKindOf({ runtime: 'eln', host: 'far-host' }, p, 'hq-host')).toBe('remote-hand');
  expect(workerKindOf({ runtime: 'codex', host: 'hq-host' }, p, 'hq-host')).toBe('codex-hand');
  expect(workerKindOf({ runtime: 'codex', host: 'far-host' }, p, 'hq-host')).toBe('codex-hand');
  expect(workerKindOf({ runtime: 'agy', host: 'hq-host' }, p, 'hq-host')).toBe('agy-hand');
  expect(workerKindOf({ runtime: 'claude-code', host: 'far-host' }, p, 'hq-host')).toBe('claude-hand');
  expect(workerKindOf({ runtime: 'grok', host: null }, p, 'hq-host')).toBeNull();
  expect(workerKindOf({ runtime: null }, p, 'hq-host')).toBeNull();
});

test('dispatchKindsFor: an explicit pause holds codex until reset · decision → none · docs keeps Claude out', () => {
  const p = { ...shipped(), pause: [{ kind: 'codex-hand' as const, until: '2026-12-08T00:00:00+09:00', untilMs: AFTER_RESET - 1_000, why: 'historical pause replay' }] };
  const hard = { id: 'ELS-SERVER-FIX', paths: ['src/els/server.ts'] };
  expect(dispatchKindsFor(hard, p, ['code'], BEFORE_RESET)).toMatchObject({ tier: 'hard', kinds: ['claude-hand', 'hand-tab', 'remote-hand', 'agy-hand'] });
  expect(dispatchKindsFor(hard, p, ['code'], BEFORE_RESET).why).toContain('codex-hand paused until 2026-12-08T00:00:00+09:00');
  expect(dispatchKindsFor(hard, p, ['code'], AFTER_RESET).kinds).toEqual(['claude-hand', 'hand-tab', 'remote-hand', 'agy-hand', 'codex-hand']);
  expect(dispatchKindsFor({ id: 'DOCS-X', paths: ['docs/a.md'] }, p, ['code'], BEFORE_RESET)).toMatchObject({ tier: 'easy', kinds: ['hand-tab', 'remote-hand', 'agy-hand'] });
  const medium = { id: 'LOGIN-RED', paths: ['src/a.ts'] };
  expect(dispatchKindsFor(medium, p, ['code'], BEFORE_RESET)).toMatchObject({ tier: 'medium', kinds: ['hand-tab', 'remote-hand', 'agy-hand', 'claude-hand'] });
  expect(dispatchKindsFor({ ...medium, priority: 'P0' }, p, ['code'], BEFORE_RESET)).toMatchObject({ tier: 'medium', kinds: ['claude-hand', 'hand-tab', 'remote-hand', 'agy-hand'], p0: true });
  expect(dispatchKindsFor({ id: 'PICK-ONE', paths: [], dispatchKind: 'decision' }, p, ['code'])).toMatchObject({ kinds: [] });
  expect(dispatchKindsFor({ id: 'ELS-SERVER-DOC', paths: ['src/els/server.ts'], dispatchKind: 'docs' }, p, ['code'], BEFORE_RESET).kinds).toEqual(['hand-tab', 'remote-hand', 'agy-hand']);
  // no idle worker of a routed kind → guardian (grow the pool) · nothing routable → BRD (board supply) · a paused kind is never picked
  expect(pickWorker(hard, [{ seat: 'HAND-09', kind: 'remote-hand' }], p, ['code'], BEFORE_RESET)).toMatchObject({ seat: 'HAND-09', kind: 'remote-hand' });
  expect(pickWorker(hard, [{ seat: 'HAND-CX', kind: 'codex-hand' }], p, ['code'], BEFORE_RESET)).toMatchObject({ seat: null, to: 'GUARDIAN' });
  expect(pickWorker(hard, [{ seat: 'HAND-CX', kind: 'codex-hand' }], p, ['code'], AFTER_RESET)).toMatchObject({ seat: 'HAND-CX', kind: 'codex-hand' });
  expect(pickWorker(hard, [], p, ['code'])).toMatchObject({ seat: null, to: 'GUARDIAN' });
  expect(pickWorker({ id: 'PICK-ONE', paths: [], dispatchKind: 'decision' }, [{ seat: 'HAND-01', kind: 'hand-tab' }], p, ['code'])).toMatchObject({ seat: null, to: 'BRD' });
  // a P0 medium cell: strict row even with mix weights (Claude first while one is idle)
  const idle = [{ seat: 'HAND-AGY-1', kind: 'agy-hand' }, { seat: 'HAND-CC-1', kind: 'claude-hand' }];
  expect(pickWorkerByMix({ ...medium, priority: 'P0' }, idle, p, ['code'], {}, BEFORE_RESET)).toMatchObject({ seat: 'HAND-CC-1', kind: 'claude-hand' });
  expect(pickWorkerByMix(medium, idle, p, ['code'], {}, BEFORE_RESET)).toMatchObject({ seat: 'HAND-AGY-1', kind: 'agy-hand' });
});

test('refusals: TC as an assigner · a reserved kind routed · an unknown tier · a missing boundary', () => {
  const doc = parse(readFileSync(join(repo, 'graphs/policies/dispatch.yaml'), 'utf8')) as Record<string, unknown>;
  expect(parseDispatchPolicy({ ...doc, assigners: ['DSP', 'TC'] }).errors).toContain('tech_responder: TC must not be an assigner (TC answers how, DSP assigns)');
  const route = { ...(doc.route as object), tiers: { ...llmRuntimeRoute().tiers } as Record<string, string[]> };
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
      hard: { 'claude-hand': 45, 'hand-tab': 25, 'remote-hand': 15, 'agy-hand': 10, 'codex-hand': 5 },
      medium: { 'hand-tab': 40, 'remote-hand': 20, 'agy-hand': 25, 'claude-hand': 10, 'codex-hand': 5 },
      easy: { 'hand-tab': 45, 'remote-hand': 20, 'agy-hand': 30, 'codex-hand': 5 },
    },
  });
  const idle = [
    { seat: 'SIM-H1', kind: 'claude-hand' },
    { seat: 'SIM-H2', kind: 'hand-tab' },
    { seat: 'SIM-H3', kind: 'remote-hand' },
  ];
  const hardCell = { id: 'SIM-ELS-FIX', paths: ['src/els/server.ts'] };
  // Fresh history: highest share (claude-hand 45%) wins.
  expect(pickWorkerByMix(hardCell, idle, p, ['code'], {}, BEFORE_RESET)).toMatchObject({ seat: 'SIM-H1', kind: 'claude-hand', tier: 'hard' });
  // After claude-hand took 4/4 (100% vs 45/85 target among the idle kinds), hand-tab (0% vs 25/85) has the largest deficit.
  expect(pickWorkerByMix(hardCell, idle, p, ['code'], { 'claude-hand': 4, 'hand-tab': 0, 'remote-hand': 0 }, BEFORE_RESET)).toMatchObject({ seat: 'SIM-H2', kind: 'hand-tab', tier: 'hard' });
  // Refusals: wrong sum or unrouted kind in mix.weights.
  const doc = parse(readFileSync(join(repo, 'graphs/policies/dispatch.yaml'), 'utf8')) as Record<string, unknown>;
  const mix = doc.mix as { weights: Record<string, Record<string, number>> };
  expect(parseDispatchPolicy({ ...doc, mix: { ...mix, weights: { ...mix.weights, easy: { 'hand-tab': 50, 'remote-hand': 40 } } } }).errors)
    .toContain('mix.weights.easy: weights must sum to 100 (got 90)');
  expect(parseDispatchPolicy({ ...doc, mix: { ...mix, weights: { ...mix.weights, easy: { 'claude-hand': 50, 'hand-tab': 30, 'remote-hand': 20 } } } }).errors)
    .toContain('mix.weights.easy.claude-hand: not in route.tiers.easy');
});
