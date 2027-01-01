import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAssumptions, pickSet } from '../../ux-sim/simkit/assumptions.js';
import { generateEdgeScenarios, judgeEdgeInvariants, runEdgeScenarios } from './edges.js';
import { loadWeavePlayPolicy, parseWeavePlayPolicy } from './policy.js';
import { parse as parseYaml } from 'yaml';

const FIX = join(import.meta.dir, 'fixtures');
const yaml = readFileSync(join(FIX, 'weave-play-demo.yaml'), 'utf8');
const set = pickSet(parseAssumptions(readFileSync(join(FIX, 'weave-play-demo.play.yaml'), 'utf8')));
const policy = loadWeavePlayPolicy();
const roots: string[] = [];
const fresh = () => { const r = mkdtempSync(join(tmpdir(), 'weave-edge-')); roots.push(r); return r; };
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

describe('live declaration policy', () => {
  test('reads an explicitly declared window without guessing when absent', () => {
    const raw = parseYaml(readFileSync(join(import.meta.dir, '../../../graphs/policies/weave-play.yaml'), 'utf8'));
    expect(parseWeavePlayPolicy(raw).liveFirstFiringWindow).toBeNull();
    raw.live = { first_firing_window: { start: '2026-12-30T00:00:00.000Z', end: '2026-12-30T01:00:00.000Z' } };
    expect(parseWeavePlayPolicy(raw).liveFirstFiringWindow).toEqual({ start: '2026-12-30T00:00:00.000Z', end: '2026-12-30T01:00:00.000Z' });
    raw.live.first_firing_window.end = '2026-12-29T00:00:00.000Z';
    expect(() => parseWeavePlayPolicy(raw)).toThrow(/first_firing_window/);
  });
});

describe('edge scenarios', () => {
  test('same seed → same list · different seed → different order', () => {
    const a = generateEdgeScenarios(yaml, set, { count: 12, seed: 7 });
    const b = generateEdgeScenarios(yaml, set, { count: 12, seed: 7 });
    const c = generateEdgeScenarios(yaml, set, { count: 12, seed: 8 });
    expect(a).toEqual(b);
    expect(a.map(s => s.id)).not.toEqual(c.map(s => s.id));
    expect(a).toHaveLength(12);
    expect(new Set(a.map(s => s.axis)).size).toBe(policy.edges.axes.length);
  });

  test('count over the policy cap is refused', () => {
    expect(() => generateEdgeScenarios(yaml, set, { count: policy.edges.maxCount + 1, seed: 1 })).toThrow(/edge-count-over-cap/);
  });

  test('effectsOnce catches a double send · visits over cap are caught', () => {
    const base = { calls: [], visits: { a: 1 }, visitCaps: { a: 1 }, terminals: ['done'], lastNode: 'done', stubbedHandlers: [] };
    expect(judgeEdgeInvariants('done', base)).toEqual({ settled: true, visitsWithinCap: true, effectsOnce: true });
    const twice = { ...base, calls: [1, 2].map(seq => ({ seq, kind: 'capability' as const, key: 'notify.channel@1', nodeId: 'n', graphId: 'g', runId: 'r', answer: 'echo' as const, ok: true, effectKey: 'k' })) };
    expect(judgeEdgeInvariants('done', twice).effectsOnce).toBe(false);
    expect(judgeEdgeInvariants('done', { ...base, visits: { a: 2 } }).visitsWithinCap).toBe(false);
    expect(judgeEdgeInvariants('failed', { ...base, lastNode: 'a' }).settled).toBe(false);
  });

  test('N=12 · run twice with one seed → the same table', async () => {
    const one = await runEdgeScenarios({ yaml, root: fresh(), set, count: 12, seed: 3 });
    const two = await runEdgeScenarios({ yaml, root: fresh(), set, count: 12, seed: 3 });
    const strip = (r: typeof one) => r.rows.map(({ playId: _p, ...rest }) => rest);
    expect(strip(one)).toEqual(strip(two));
    expect(one.count).toBe(12);
    expect(one.rate).toBe(one.passed / 12);
    expect(one.passed).toBe(12);
  }, 120_000);
});
