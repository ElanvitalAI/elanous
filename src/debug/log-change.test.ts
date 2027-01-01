// LOG-SAYS-IT-ONCE: an answer asked again and again is written when it changes, and the hits of a judge's round are one row.
import { expect, spyOn, test } from 'bun:test';
import { roundFacts } from '../kit/pr-facts/sign-cache.js';
import { logWhenChanged } from './log-change.js';
import { debug } from './log.js';

test('the same answer is written once per place, a changed one at once, and again when it changes back', () => {
  const heard = spyOn(debug, 'isAnySinkEnabled').mockReturnValue(true), log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    const say = (place: string, root: string) => logWhenChanged('test.change', 'path', place, { root });
    for (let i = 0; i < 1000; i++) { say('a', '1'); say('b', '2'); }
    expect(log.mock.calls.map(c => c[2])).toEqual([{ root: '1' }, { root: '2' }]);
    say('a', '3'); say('a', '3'); say('a', '1');
    expect(log.mock.calls.slice(2).map(c => c[2])).toEqual([{ root: '3' }, { root: '1' }]);
    heard.mockReturnValue(false); say('c', '4'); heard.mockReturnValue(true); say('c', '4'); say('c', '4');
    expect(log.mock.calls.slice(4)).toHaveLength(2);   // nobody heard the first
  } finally { log.mockRestore(); heard.mockRestore(); }
});

test('hits of a round are one row with their count, a miss keeps its own, and a long round says its count every ten minutes', () => {
  const rows: [string, object][] = []; let at = 0;
  const log = roundFacts((event, data) => rows.push([event, data]), () => at);
  const row = (pr: number, phase: 'collect' | 'sign', outcome: 'hit' | 'miss') => ({ pr, head: null, phase, outcome, ms: 1.4 });
  log.end();
  for (let pr = 1; pr <= 3; pr++) { log(row(pr, 'collect', 'hit')); log(row(pr, 'sign', 'hit')); }
  log(row(4, 'collect', 'miss'));
  expect(rows).toEqual([['miss', row(4, 'collect', 'miss')]]);
  log.end(); log.end();
  expect(rows.slice(1)).toEqual([['hit', { count: 6, collect: 3, sign: 3, prs: 3, ms: 8 }]]);
  log(row(1, 'sign', 'hit')); at = 11 * 60_000; log(row(1, 'sign', 'hit'));
  expect(rows.slice(2)).toEqual([['hit', { count: 2, collect: 0, sign: 2, prs: 1, ms: 3 }]]);
});

test('a real process writes the count when it ends', () => {
  const code = `const { roundFacts } = await import(${JSON.stringify(`${import.meta.dir}/../kit/pr-facts/sign-cache.ts`)});
    const log = roundFacts((e, d) => console.log(e, JSON.stringify(d))); for (let i = 0; i < 5; i++) log({ pr: i, head: null, phase: 'collect', outcome: 'hit', ms: 1 }); process.exit(0);`;
  const run = Bun.spawnSync([process.execPath, '-e', code]);
  expect(run.stdout.toString()).toContain('hit {"count":5,"collect":5,"sign":0,"prs":5,"ms":5}');
});
