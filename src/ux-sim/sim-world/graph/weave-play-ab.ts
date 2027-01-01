import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const runWeavePlayAb: SimWorldScenario['run'] = async (ctx) => {
  // Keep the scene loadable when the landed A/B body is ablated: the missing export becomes a measured row failure,
  // rather than a module-load failure that skips every assertion.
  const { comparePlayWeaves } = await import('../../../graph-v2/play/play.js');
  const yaml = readFileSync(join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8')
    .replace('ok: approve-post, fail: done', 'ok: done, fail: done');
  const trigger = { url: 'https://example.test/post/1', text: 'example' };
  const good = { name: 'good', llm: 'stub' as const, trigger };
  const bad = { name: 'bad', llm: 'stub' as const, trigger, stubs: { fetch: { ok: false, outcome: 'fail' } } };
  const slow = { name: 'slow', llm: 'stub' as const, trigger, stubs: { fetch: { delayMs: 1000 } } };
  const opts = { root: ctx.universeRoot, seeds: [7], edgeCount: 1 };
  const a = { yaml, set: bad }, b = { yaml, set: good };
  // Cache only within this scene; each edition below enters the real A/B door independently.
  const once = <T>(run: () => Promise<T>) => { let result: Promise<T> | undefined; return () => result ??= run(); };
  const better = once(() => comparePlayWeaves({ ...opts, a, b }));
  const repeat = once(() => comparePlayWeaves({ ...opts, a, b }));
  const regressed = once(() => comparePlayWeaves({ ...opts, a: b, b: a }));
  const tie = once(() => comparePlayWeaves({ ...opts, a: b, b }));
  const sameHashDifferentSet = once(() => comparePlayWeaves({ ...opts, a: { yaml, set: good }, b: { yaml, set: bad } }));
  const slower = once(() => comparePlayWeaves({ ...opts, a: b, b: { yaml, set: slow } }));
  const improvedEdition = once(() => comparePlayWeaves({ ...opts, a, b }));
  const regressedEdition = once(() => comparePlayWeaves({ ...opts, a: b, b: a }));
  const table = [
    { part: 'C1.1 same seeds and edge count on each side', event: async () => [ (await better()).a.receipt, (await better()).b.receipt ].map(side => side?.runs.map(run => [run.seed, run.scene])), expect: [[[7, 'play'], [7, 'edge-1']], [[7, 'play'], [7, 'edge-1']]] },
    { part: 'C1.2 b-better', event: async () => (await better()).verdict, expect: 'b-better' },
    { part: 'C1.3 a-better', event: async () => (await slower()).verdict, expect: 'a-better' },
    { part: 'C1.4 tie', event: async () => (await tie()).verdict, expect: 'tie' },
    { part: 'E1.1 same graph hash', event: async () => (await tie()).comparison.sameGraphHash, expect: true },
    { part: 'E1.2 same graph hash reason', event: async () => (await tie()).comparison.why, expect: 'same graph hash and same set: the sides are identical, so the verdict must be tie' },
    { part: 'C1.5 b-regressed', event: async () => (await regressed()).verdict, expect: 'b-regressed' },

    { part: 'C2.1 identical receipt bytes', event: async () => JSON.stringify(await better()) === JSON.stringify(await repeat()), expect: true },
    { part: 'C2.2 A receipt bytes', event: async () => JSON.stringify((await better()).a.receipt) === JSON.stringify((await repeat()).a.receipt), expect: true },
    { part: 'C2.3 B receipt bytes', event: async () => JSON.stringify((await better()).b.receipt) === JSON.stringify((await repeat()).b.receipt), expect: true },
    { part: 'E1.3 same hash set comparison', event: async () => (await sameHashDifferentSet()).comparison.kind, expect: 'set' },
    { part: 'E1.4 same hash set reason', event: async () => (await sameHashDifferentSet()).comparison.why, expect: 'same graph hash: only the assumption sets differ' },
    // U1.1: the two editions are test inputs; their creation here is not a product synthesis assertion.
    { part: 'U1.2 synthetic improvement', event: async () => (await improvedEdition()).verdict, expect: 'b-better' },
    { part: 'U1.3 synthetic regression', event: async () => (await regressedEdition()).verdict, expect: 'b-regressed' },
    { part: 'C1.2 existing receipt schema', event: async () => (await better()).schema, expect: 'simkit-ab@1' },
  ];
  const failures: string[] = [];
  for (const row of table) {
    try {
      const observed = await row.event();
      if (JSON.stringify(observed) !== JSON.stringify(row.expect)) failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`);
    } catch (error) {
      failures.push(`${row.part}: expected ${JSON.stringify(row.expect)}, observed ${String(error)}`);
    }
  }
  ctx.recorder.event('weave-play-ab', { failures });
  if (failures.length) return { ok: false, diff: failures.join('\u2028'), reason: failures.join('\u2028') };
  return { ok: true };
};

export const runWeavePlayAbHashTie: SimWorldScenario['run'] = async (ctx) => {
  const { comparePlayWeaves } = await import('../../../graph-v2/play/play.js');
  const yaml = readFileSync(join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-play-demo.yaml'), 'utf8')
    .replace('ok: approve-post, fail: done', 'ok: done, fail: done');
  const trigger = { url: 'https://example.test/post/1', text: 'example' };
  const good = { name: 'good', llm: 'stub' as const, trigger };
  const alias = { name: 'good-alias', llm: 'stub' as const, trigger };
  const bad = { name: 'bad', llm: 'stub' as const, trigger, stubs: { fetch: { ok: false, outcome: 'fail' } } };
  const opts = { root: ctx.universeRoot, seeds: [7], edgeCount: 1 };
  const same = await comparePlayWeaves({ ...opts, a: { yaml, set: good }, b: { yaml, set: good } });
  const sets = await comparePlayWeaves({ ...opts, a: { yaml, set: good }, b: { yaml, set: bad } });
  const renamed = await comparePlayWeaves({ ...opts, a: { yaml, set: good }, b: { yaml, set: alias } });
  const reordered = await comparePlayWeaves({ ...opts, a: { yaml, set: good }, b: { yaml, set: { trigger, llm: 'stub' as const, name: 'good' } } });
  const again = await comparePlayWeaves({ ...opts, a: { yaml, set: good }, b: { yaml, set: good } });
  const actual = [reordered.comparison.kind, same.comparison.why.includes('tie'), sets.comparison.why.includes('only the assumption sets differ'), same.digest === again.digest, same.verdict, same.comparison.kind, same.a.graphHash === same.b.graphHash, sets.comparison.kind, sets.verdict, renamed.comparison.kind, renamed.verdict];
  const expected = ['identical', true, true, true, 'tie', 'identical', true, 'set', 'b-regressed', 'set', 'tie'];
  ctx.recorder.event('weave-play-ab-hash-tie', { actual, receipts: { same, sets, renamed, reordered, again } });
  if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, diff: JSON.stringify(actual), reason: 'hash-tie contract differs from expectations' };
  return { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'WEAVE-PLAY-AB', title: 'Weave Play A/B', run: runWeavePlayAb },
  { id: 'WEAVE-PLAY-AB-CORE-REST-HASH-TIE', title: 'Weave Play A/B same-graph-hash tie', run: runWeavePlayAbHashTie },
];
