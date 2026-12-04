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

test('ARG: a file over the conflict threshold serializes · a low LLM success rate skips the LLM', () => {
  const now = Date.parse('2026-12-04T00:00:00Z');
  const row = (over: Partial<LedgerRow>): LedgerRow => ({ at: now - 3600_000, pr: 1, outcome: 'merged', conflictFiles: [], resolutions: [], resolver: policy.llm.resolver, ...over });
  const rows = [
    ...Array.from({ length: 3 }, () => row({ conflictFiles: ['src/hot.ts'] })),
    ...Array.from({ length: 5 }, () => row({ resolutions: [{ type: 'llm', ok: false }] })),
    row({ at: now - 48 * 3600_000, conflictFiles: ['src/old.ts'] }),
  ];
  const plan = adaptPlan(rows, policy, ['src/hot.ts', 'src/old.ts', 'src/cold.ts'], now);
  expect(plan.serialize).toEqual(['src/hot.ts']);
  expect(plan.skipLlm).toBe(true);
  expect(plan.knownToLlm).toBe(false);
  expect(plan.fired).toEqual(['hot-file-serialize', 'llm-low-success']);
  expect(adaptPlan([], policy, ['src/hot.ts'], now).fired).toEqual([]);
  // another resolver version's failures never gate this resolver (12-04: old-resolver cards kept ARG skip-llm on)
  const old = rows.map((r) => ({ ...r, resolver: `${policy.llm.resolver}-old` }));
  expect(adaptPlan(old, policy, ['src/hot.ts'], now).skipLlm).toBe(false);
  expect(adaptPlan(old, policy, ['src/hot.ts'], now).serialize).toEqual(['src/hot.ts']);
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
});
