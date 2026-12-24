// LOOP-TICK-ORPHANS (11-30): the reap loop fetches once per tick — origin/main ⊕ only the heads missing locally.
import { expect, test } from 'bun:test';
import { prefetchPrHeads } from './land-graph-cli.js';
import type { PrInfo } from '../land-graph/land-graph.js';

const pr = (number: number, head: string) => ({ number, head }) as unknown as PrInfo;

test('one fetch: main ⊕ the missing heads as pull/<n>/head', () => {
  const calls: string[][] = [];
  const environments: Array<NodeJS.ProcessEnv | undefined> = [];
  const have = new Set(['aaaa']);
  const ok = prefetchPrHeads('/repo', [pr(1, 'aaaa'), pr(2, 'bbbb'), pr(3, 'cccc')], (args, env) => {
    calls.push(args);
    environments.push(env);
    if (args[0] === 'cat-file') return { status: have.has(args[2]!.replace('^{commit}', '')) ? 0 : 1 };
    return { status: 0 };
  });
  expect(ok).toBe(true);
  expect(calls.filter(c => c[0] === 'fetch')).toEqual([['fetch', '-q', 'origin', 'main', 'pull/2/head', 'pull/3/head']]);
  expect(environments.map(env => env?.GIT_NO_LAZY_FETCH)).toEqual(['1', '1', '1', undefined]);
});

test('a failed fetch reports false (superseded then fetches on its own)', () => {
  expect(prefetchPrHeads('/repo', [pr(4, 'dddd')], (args) => ({ status: args[0] === 'fetch' ? 128 : 1 }))).toBe(false);
});
