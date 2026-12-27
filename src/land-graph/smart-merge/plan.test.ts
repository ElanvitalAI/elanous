import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptFixup, adaptPlan, classifyMerge, intentBlock, parseOwnerAnswer, knownKind, parseSmartMergeGraphPolicy, sharedSymbols, symbolOf, type LedgerRow } from './plan.js';

const policy = parseSmartMergeGraphPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/smart-merge-graph.yaml'), 'utf8'));

test('merge classes: conflict wins, then head markers, then uptodate, then semantic risk', () => {
  // the floor comes from the policy file (NUMGUARD: no bound literal in the test)
  const floor = policy.semantic.minSharedSymbols;
  const at = (o: Partial<Parameters<typeof classifyMerge>[0]>) => classifyMerge({ conflicted: [], headMarkers: [], sharedSymbols: 0, upToDate: false, minSharedSymbols: floor, ...o });
  expect(at({ conflicted: ['a.ts'], headMarkers: ['b.ts'], sharedSymbols: floor + 2 })).toBe('conflict');
  expect(at({ headMarkers: ['b.ts'], upToDate: true })).toBe('markers');
  expect(at({ upToDate: true })).toBe('uptodate');
  expect(at({ sharedSymbols: floor })).toBe('risk');
  expect(at({})).toBe('clean');
});

test('semantic risk = the same symbol touched on both sides', () => {
  expect(symbolOf('export async function organTick(spec: OrganSpec')).toBe('organTick');
  expect(symbolOf('class Foo {')).toBe('Foo');
  const main = ['+++ b/src/t.ts', '@@ -10,0 +11 @@ export function tick(a: number) {', '+x'].join('\n');
  const pr = ['+++ b/src/t.ts', '@@ -12,0 +13 @@ export function tick(a: number) {', '+y', '@@ -40 +41 @@ function other() {', '+z'].join('\n');
  expect(sharedSymbols(main, pr)).toEqual([{ file: 'src/t.ts', symbol: 'tick' }]);
});

test('known patterns: lockfile · generated · registry (JSON) · else null', () => {
  const p = { takeMain: ['src/version/packed-revision.json'], generated: ['src/generated/**'], lockfiles: ['bun.lock'], registry: ['docs/changelog/**'] };
  expect(knownKind('bun.lock', p)).toBe('lockfile');
  expect(knownKind('src/generated/a/b.ts', p)).toBe('generated');
  expect(knownKind('src/version/packed-revision.json', p)).toBe('generated');
  expect(knownKind('docs/changelog/x.md', p)).toBe('registry');
  expect(knownKind('src/any.json', p)).toBe('registry');
  expect(knownKind('src/kit/elan-organ/tick.ts', p)).toBeNull();
});

test('ARG: a file over the conflict threshold serializes · a low LLM success rate is observable', () => {
  const now = Date.parse('2026-12-04T00:00:00Z');
  const row = (over: Partial<LedgerRow>): LedgerRow => ({ at: now - 3600_000, pr: 1, outcome: 'merged', conflictFiles: [], resolutions: [], resolver: policy.llm.resolver, ...over });
  const rows = [
    ...Array.from({ length: 3 }, () => row({ conflictFiles: ['src/hot.ts'] })),
    // the last LLM try 10 min ago — inside probe_every_min, so the rule holds (no probe this run)
    ...Array.from({ length: 5 }, () => row({ at: now - 10 * 60_000, resolutions: [{ type: 'llm', ok: false }] })),
    row({ at: now - 48 * 3600_000, conflictFiles: ['src/old.ts'] }),
  ];
  const plan = adaptPlan(rows, policy, ['src/hot.ts', 'src/old.ts', 'src/cold.ts'], now);
  expect(plan.serialize).toEqual(['src/hot.ts']);
  expect(plan.lowLlmSuccess).toBe(true);
  expect(plan.knownToLlm).toBe(false);
  expect(plan.fired).toEqual(['hot-file-serialize', 'llm-low-success']);
  expect(adaptPlan([], policy, ['src/hot.ts'], now).fired).toEqual([]);
  // another resolver version's failures never gate this resolver (12-04: old-resolver cards kept ARG observe-llm on)
  const old = rows.map((r) => ({ ...r, resolver: `${policy.llm.resolver}-old` }));
  expect(adaptPlan(old, policy, ['src/hot.ts'], now).lowLlmSuccess).toBe(false);
  expect(adaptPlan(old, policy, ['src/hot.ts'], now).serialize).toEqual(['src/hot.ts']);
});

test('SMART-MERGE-SKIP-LLM-LATCH: per-run unit (12-07 9/33 files vs 7/17 runs) · half-open probe releases a held rule', () => {
  const now = Date.parse('2026-12-07T10:00:00Z');
  const rule = policy.arg.rules.find((r) => r.id === 'llm-low-success')!;
  expect([rule.unit, rule.probeEveryMin]).toEqual(['run', 30]);
  const row = (min: number, outcome: string, llm: boolean[]): LedgerRow => ({ at: now - min * 60_000, pr: 1, outcome, conflictFiles: [], resolutions: llm.map((ok) => ({ type: 'llm' as const, ok })), resolver: policy.llm.resolver });
  // 출처: ~/.elanous/land-graph/smart-merge.jsonl 12-07 (resolver intent-1 · 24 h) — 17 runs with an LLM step · 7 merged ·
  // 33 resolved files · 9 ok. The 10 failed runs carried 24 failed files (6- and 8-file runs among them).
  const today = [
    ...Array.from({ length: 7 }, (_, i) => row(20 + i, 'merged', i < 2 ? [true, true] : [true])),
    ...[[false, false, false, false, false, false], [false, false, false, false, false, false, false, false], [false, false], [false, false],
      [false], [false], [false], [false], [false], [false]].map((l, i) => row(15 + i, 'card', l)),
  ];
  const files = today.flatMap((r) => r.resolutions);
  expect([files.filter((x) => x.ok).length, files.length]).toEqual([9, 33]);
  const p = adaptPlan(today, policy, [], now);
  expect(p.facts.successRate.llm!.rate! < 0.3).toBe(true); // the file unit would have latched
  expect([p.lowLlmSuccess, p.fired, p.probes]).toEqual([false, [], []]); // 7/17 runs = 0.41 ≥ 0.3
  // a real low run rate: held while the last try is fresh · a probe once it is probe_every_min old · a green probe releases it
  const low = Array.from({ length: 6 }, (_, i) => row(10 + i, 'card', [false]));
  expect(adaptPlan(low, policy, [], now)).toMatchObject({ lowLlmSuccess: true, fired: ['llm-low-success'], probes: [] });
  const stale = low.map((r) => ({ ...r, at: r.at - 30 * 60_000 }));
  expect(adaptPlan(stale, policy, [], now)).toMatchObject({ lowLlmSuccess: false, fired: [], probes: ['llm-low-success'] });
  const afterProbes = [...stale, ...Array.from({ length: 3 }, (_, i) => row(1 + i, 'merged', [true]))];
  expect(adaptPlan(afterProbes, policy, [], now)).toMatchObject({ lowLlmSuccess: false, fired: [], probes: [] }); // 3/9 = 0.33 ≥ 0.3
});

test('policy fails closed on a missing number', () => {
  expect(() => parseSmartMergeGraphPolicy('schema: smart-merge-graph/1\nmerge: {}\n')).toThrow();
});

test('parseOwnerAnswer: first word decides · combine needs a how · anything else = no verdict', () => {
  expect(parseOwnerAnswer('main — the slot belongs to main')).toEqual({ verdict: 'main', how: 'the slot belongs to main' });
  expect(parseOwnerAnswer('PR')).toEqual({ verdict: 'pr', how: '' });
  expect(parseOwnerAnswer('ours')?.verdict).toBe('pr');
  expect(parseOwnerAnswer('combine: await need() in use()')).toEqual({ verdict: 'combine', how: 'await need() in use()' });
  expect(parseOwnerAnswer('combine')).toBeNull();
  expect(parseOwnerAnswer('not sure')).toBeNull();
  expect(parseOwnerAnswer(null)).toBeNull();
});

test('intentBlock: one section per source · empty answers dropped · cut to the policy cap', () => {
  expect(intentBlock([], policy.intent.maxChars)).toBe('');
  const b = intentBlock([{ from: 'loop:dispatch@1', text: 'need() became async' }, { from: 'x', text: '  ' }], policy.intent.maxChars);
  expect(b).toContain('[loop:dispatch@1] need() became async');
  expect(b).not.toContain('[x]');
  expect(intentBlock([{ from: 'a', text: 'y'.repeat(policy.intent.maxChars * 2) }], policy.intent.maxChars).length).toBe(policy.intent.maxChars);
});

test('acceptFixup: only shown files · no markers · under the cap', () => {
  const marks = (t: string) => t.includes('<<<<<<<');
  expect(acceptFixup(['a.ts'], null, policy.fixup.maxChars, marks).ok).toBe(false);
  expect(acceptFixup(['a.ts'], { 'b.ts': 'x' }, policy.fixup.maxChars, marks).ok).toBe(false);
  expect(acceptFixup(['a.ts'], { 'a.ts': '<<<<<<< ours\n' }, policy.fixup.maxChars, marks).ok).toBe(false);
  expect(acceptFixup(['a.ts'], { 'a.ts': 'z'.repeat(policy.fixup.maxChars + 1) }, policy.fixup.maxChars, marks).ok).toBe(false);
  expect(acceptFixup(['a.ts'], { 'a.ts': 'export const ok = 1;\n' }, policy.fixup.maxChars, marks)).toEqual({ ok: true, files: ['a.ts'] });
  expect(acceptFixup(['a.ts'], { 'a.ts': 'z'.repeat(policy.fixup.maxChars + 1) }, policy.fixup.maxChars, marks, () => 1)).toEqual({ ok: true, files: ['a.ts'] }); // not-policy: one new character in a long file
});


test('head-move backoff clamps policy values on read', () => {
  const yaml = readFileSync(join(import.meta.dir, '../../../graphs/policies/smart-merge-graph.yaml'), 'utf8');
  for (const [input, expected] of [[0, 60], [99999, 1440]]) {
    expect(parseSmartMergeGraphPolicy(yaml.replace(/head_move_backoff_max_min: .*/, `head_move_backoff_max_min: ${input}`)).headMoveBackoffMaxMin).toBe(expected!);
  }
});
