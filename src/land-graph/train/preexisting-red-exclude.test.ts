// TRAIN-PREEXISTING-RED-EXCLUDE (delta of #48797): a bundle that bare main itself fails is main's red — its checks, shards and
// flaky marks leave the flaky · unmeasured · host signals; other bundles still count.
import { expect, test } from 'bun:test';
import { ledgerSignals, mainRedCommits } from './adapt.js';

const at = '2026-12-21T00:00:00.000Z';
test('checks · shards · flaky marks on a main-red bundle leave the signals; the main-red row itself still counts', () => {
  const rows = [
    { event: 'train.check', at, commit: 'bad', verdict: 'unmeasured' },
    { event: 'train.shard', at, commit: 'bad', host: 'h1', verdict: 'unmeasured' },
    { event: 'train.flaky', at, commit: 'bad', pr: 1 },
    { event: 'train.main-red', at, main: 'm', commit: 'bad' },
    { event: 'train.check', at, commit: 'ok', verdict: 'unmeasured' },
    { event: 'train.shard', at, commit: 'ok', host: 'h1', verdict: 'unmeasured' },
    { event: 'train.flaky', at, commit: 'ok', pr: 2 },
    { event: 'train.check', at, verdict: 'green' },
  ];
  expect([...mainRedCommits(rows)]).toEqual(['bad']);
  const s = ledgerSignals(rows, 10);
  expect(s).toEqual({ checks: 2, mainRed: 1, flaky: 1, unmeasured: 1, hosts: { h1: { pass: 0, fail: 1 } } });
  // without the attribution every row counts (the old reading)
  const plain = ledgerSignals(rows.filter(r => r.event !== 'train.main-red'), 10);
  expect(plain).toMatchObject({ checks: 3, flaky: 2, unmeasured: 2, hosts: { h1: { pass: 0, fail: 2 } } });
});
