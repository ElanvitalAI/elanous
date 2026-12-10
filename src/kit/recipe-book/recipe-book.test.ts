import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { FEATURE_MATURITY } from '../../maturity/feature-maturity.js';
import { LEVERS, renderThroughputBlock, type ThroughputVerdict } from '../../loops/throughput-controller.js';
import { RECIPES_PER_CONTEXT, findRecipes, parseRecipe, readRecipeBook, recipeContextLines, recipeHintLine, recipesForSignals, renderRecipe, signalMatches } from './index.js';

const REPO = join(import.meta.dir, '..', '..', '..');
const book = readRecipeBook();

describe('recipe book — lint ratchet (graphs/recipes)', () => {
  test('every recipe parses with zero errors', () => {
    expect(book.errors).toEqual([]);
    // more than the nine throughput levers: the 11-30 hand fixes and the absorbed landing cards ride with them
    expect(book.recipes.length).toBeGreaterThan(Object.values(LEVERS).length);
  });
  test('a present device names a repo file that exists (ops files outside the repo start with ~/)', () => {
    const bad = book.recipes.filter(r => r.device.state === 'present' && !r.device.evidence!.startsWith('~/') && !existsSync(join(REPO, r.device.evidence!)))
      .map(r => `${r.id}: ${r.device.evidence}`);
    expect(bad).toEqual([]);
  });
  test('every check line calls a registered eln root command (or els)', () => {
    const roots = new Set(Object.keys(FEATURE_MATURITY.cliRoot));
    const bad = book.recipes.flatMap(r => r.check.filter(c => c.startsWith('eln ') && !roots.has(c.split(' ')[1]!)).map(c => `${r.id}: ${c}`));
    expect(bad).toEqual([]);
    expect(roots.has('recipe')).toBe(true);
  });
  test('every throughput lever (but L-NONE) has its recipe — the pulse lever id is the recipe id', () => {
    const ids = new Set(book.recipes.map(r => r.id));
    const missing = Object.values(LEVERS).map(l => l.id).filter(id => id !== 'L-NONE' && !ids.has(id));
    expect(missing).toEqual([]);
  });
  test('every pulse signal names a throughput constraint the controller emits (LEVERS key)', () => {
    const kinds = new Set(Object.keys(LEVERS));
    const bad = book.recipes.flatMap(r => r.signals.filter(s => s.source === 'pulse' && !kinds.has(s.match)).map(s => `${r.id}: ${s.match}`));
    expect(bad).toEqual([]);
  });
  test('every top-blocker kind with a recipe names a kind the policy ranks', () => {
    const kinds = Object.keys(((parseYaml(readFileSync(join(REPO, 'graphs/policies/op-world.yaml'), 'utf8')) as { top_blocker: { kinds: Record<string, unknown> } }).top_blocker.kinds));
    const bad = book.recipes.flatMap(r => r.signals.filter(s => s.source === 'top-blocker' && !kinds.includes(s.match)).map(s => `${r.id}: ${s.match}`));
    expect(bad).toEqual([]);
  });
});

describe('recipe parse — the schema refuses a half recipe', () => {
  test('missing device fields and a bad id are named', () => {
    const r = parseRecipe(['schema: recipe/1', 'id: bad-id', 'title: x', 'signals: [{ source: nowhere, match: a }]', 'check: ["ls"]',
      'device: { state: missing, name: n }', 'manual: [m]', 'owner: OP', 'lesson: l', 'source: { date: 2026-11-30, refs: ["#1"] }'].join('\n'), 'bad-id.yaml');
    expect(r.errors.some(e => e.includes('id "bad-id"'))).toBe(true);
    expect(r.errors.some(e => e.includes('signal source "nowhere"'))).toBe(true);
    expect(r.errors.some(e => e.includes('check «ls»'))).toBe(true);
    expect(r.errors.some(e => e.includes('device missing → cell'))).toBe(true);
  });
});

describe('recipe find — a signal picks its recipe', () => {
  const first = (q: string) => findRecipes(book, q)[0]?.recipe.id;
  test('pulse constraint · incident key · ledger text · word', () => {
    expect(first('land-slots')).toBe('L-SLOTS');
    expect(first('L-HAND-WIP-PARKED')).toBe('L-HAND-WIP-PARKED');
    expect(first('subject-lost:cos:1a2b3c4d')).toBe('L-LOOP-SUBJECT-LOST');
    expect(first('database is locked')).toBe('L-MSG-LEDGER-LOCKED');
    expect(first('RAIL_RC=78')).toBe('L-RAIL-TEMPLATE-FAILCLOSED');
    expect(findRecipes(book, 'zzzz-no-such-thing')).toEqual([]);
  });
  test('live signals → recipes (sources must agree)', () => {
    expect(signalMatches({ source: 'incident', match: 'subject-lost' }, { source: 'incident', value: 'subject-lost:cos:ab12' })).toBe(true);
    expect(signalMatches({ source: 'incident', match: 'subject-lost' }, { source: 'pulse', value: 'subject-lost' })).toBe(false);
    expect(recipesForSignals(book, [{ source: 'pulse', value: 'ready-drought' }]).map(r => r.id)).toEqual(['L-SUPPLY']);
    expect(recipesForSignals(book, [{ source: 'pulse', value: 'on-target' }])).toEqual([]);
  });
  test('show card carries device state, manual and source', () => {
    const card = renderRecipe(book.recipes.find(r => r.id === 'L-PROXY-LANE-P0-FOLDED')!);
    expect(card).toContain('장치: 장치 있음');
    expect(card).toContain('(src/msg/proxy-lane.ts)');
    expect(card).toContain('--crown-directive');
    const gap = renderRecipe(book.recipes.find(r => r.id === 'L-STALE-LOCK-FILE')!);
    expect(gap).toContain('장치: 장치 없음');
    expect(gap).toContain('칸 STALE-LOCK-RECLAIM');
  });
});

describe('recipe find — the 12-01 recipes by their representative words (한국어 · English)', () => {
  const first = (q: string) => findRecipes(book, q)[0]?.recipe.id;
  const cases: Array<[string, string, string]> = [
    ['L-HAND-WIP-PARKED', '착지 대기', 'WIP'],
    ['L-RECEIPT-DELTA', '영수 델타', 'patch-id'],
    ['L-HOT-FILE-SMART-MERGE', '구조 병합', 'churn'],
    ['L-RAIL-TEMPLATE-FAILCLOSED', '레일 막힘', 'RAIL_RC=78'],
    ['L-STALE-LOCK-FILE', '잠금', 'stale lock'],
    ['L-RELEASE-STATUS-STALE', '발행 상태', 'release status'],
    ['L-STUCK-HAND-UNSEEN', '막힌 손 집계', 'unknown'],
    ['L-AGY-PROMPT-STALL', '신뢰 화면', 'agy'],
    ['L-JUDGE-OVERSTRICT', '서명 거부', 'NOT_SIGNED'],
    ['L-A-NO-LEVER', '권한 밖', 'lever'],
    ['L-REMOTE-FUEL-OUT', '연료', 'fuel'],
    ['L-UPDATEALL-NO-ACTOR', '원격 행위자', 'catch-up failed'],
  ];
  for (const [id, ko, en] of cases) test(`${id} ← «${ko}» · «${en}»`, () => { expect(first(ko)).toBe(id); expect(first(en)).toBe(id); });
  test('pruned and merged ids are gone (no stale recipe)', () => {
    const ids = new Set(book.recipes.map(r => r.id));
    for (const gone of ['L-SERIAL-SAME-FILE', 'L-SUPPLY-ZERO-BRD', 'L-SLOT-FLOOR-PINNED', 'L-WORK-CLAIM-MISSING', 'L-RAIL-RC-MASKED']) expect(ids.has(gone)).toBe(false);
    expect(book.recipes.filter(r => r.related.some(x => !ids.has(x))).map(r => r.id)).toEqual([]);
  });
});

describe('recipe find — the 12-10 hand fixes reach their owner organ (ORGAN-SELF-HEAL-RECIPES-1210)', () => {
  const first = (q: string) => findRecipes(book, q)[0]?.recipe.id;
  const cases: Array<[string, string, string]> = [
    ['L-LAND-DECIDE-REMOTE-FACTS', 'gh not found', 'TRAIN-MANAGER'],
    ['L-TICK-PHASE-OVERRUN', 'timed out after 2700000 ms', 'TRAIN-MANAGER'],
    ['L-HAND-RECEIPT-NOT-AT-HQ', 'receipt-not-delivered', 'GATE-DESK'],
    ['L-REPAIR-LANE-NEEDS-REBUILD', 'repair lane: needs-rebuild', 'TRAIN-MANAGER'],
    ['L-SHARD-HOST-COLD', 'train.shard-cold-bench', 'TRAIN-MANAGER'],
    ['L-STALE-HEAD-HOTLOOP', 'train.green-intake-skip', 'TRAIN-MANAGER'],
    ['L-DOCTOR-BRAIN-TIMEOUT', 'ended at brain', 'COS'],
    ['L-ACTUATOR-RESERVE-DEFERRED', 'reached for ordinary runs', 'GUARDIAN'],
    ['L-ORPHAN-SIM-CHILD', 'orphan-sim-child', 'GUARDIAN'],
    ['L-LLM-WINDOW-RESET-LAG', 'llm.window.reset', 'GUARDIAN'],
  ];
  for (const [id, signal, owner] of cases) test(`${id} ← «${signal}» · owner ${owner}`, () => {
    expect(first(signal)).toBe(id);
    const r = book.recipes.find(x => x.id === id)!;
    expect(r.owner).toContain(owner);
    expect(r.owner).not.toMatch(/^OP\b/u);
    expect(recipesForSignals(book, [{ source: 'log', value: `x ${signal} y` }]).map(x => x.id)).toContain(id); // a broader neighbour (e.g. L-LAND-TICK «orphan») may share the line
  });
});

describe('print paths carry the recipe id', () => {
  const verdict = (kind: string, lever: string): ThroughputVerdict => ({
    at: '2026-11-30T09:00:00.000Z', measured: { lands: 3, greens: 2, targets: { landsPerH: 10, greensPerH: 10 }, ceilingLandsPerH: 6, pipeline: 30 }, chain: 'land',
    active: [{ kind, signal: 's' }], binding: { kind, signal: 's' },
    lever: { id: lever, actor: 'op', owner: 'OP', mechanism: 'm', what: 'w', commands: [], doneWhen: 'd', actions: [] },
    safety: [], hotFiles: [], unmeasured: [],
  } as unknown as ThroughputVerdict);
  test('pulse throughput block names the recipe of the binding constraint', () => {
    expect(renderThroughputBlock(verdict('land-slots', 'L-SLOTS'))).toContain('📖 레시피 L-SLOTS');
    expect(renderThroughputBlock(verdict('land-slots', 'L-SLOTS'))).toContain('eln recipe show L-SLOTS');
  });
  test('hint line and WORLD context lines (≤ 3 recipes)', () => {
    expect(recipeHintLine([{ source: 'incident', value: 'subject-lost:cos:ab12' }], book)).toBe('📖 레시피 L-LOOP-SUBJECT-LOST — eln recipe show L-LOOP-SUBJECT-LOST');
    const ctx = recipeContextLines([{ source: 'top-blocker', value: 'hands-frozen' }, { source: 'top-blocker', value: 'ready-drought' }, { source: 'top-blocker', value: 'land-dead' }, { source: 'top-blocker', value: 'hot-file-churn' }], book);
    expect(ctx.length).toBe(1 + RECIPES_PER_CONTEXT); // a header line ⊕ the capped recipe lines
    expect(ctx[0]).toContain('Recipes for the signals now');
    expect(recipeContextLines([], book)).toEqual([]);
  });
});
