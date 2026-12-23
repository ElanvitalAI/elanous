// SHARD-HOST-COLD-BENCH scene — 12-10 17:38 KST the guardian added a spot batch (spot-aws-12101738-* · c8g-2xl · 16 GB). Its slot
// probe reads «0 GB of -1 GB» under the 16 GB reserve, so every isolation / tsc shard placed there came back rc=2 unmeasured — and
// each new car drew the same hosts again (repeatedUnmeasuredHosts is scoped to the same cars). Rows below are the train ledger's
// shard-attempt rows from 08:59–09:12Z (carsKey shortened). RED before: no host-scoped memory → the cold host stays eligible.
// GREEN after: the shipped YAML's check.host_unmeasured_bench benches it for that kind; a warm host, another kind, an old row,
// a timeout (rc 124) or a later green does not.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { benchedColdHosts } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

const A = (at: string, shard: string, host: string, verdict: string, rc: number, carsKey = '[[44454,"2b26"]]') =>
  JSON.stringify({ at, event: 'train.shard-attempt', shard, host, carsKey, verdict, rc });
const LEDGER = [
  A('2026-12-10T08:59:19.000Z', 'isolation', 'spot-aws-12101738-3199dd3d', 'unmeasured', 2, '[[45077,"5c70"]]'),
  A('2026-12-10T08:59:27.000Z', 'isolation', 'spot-aws-12101738-3199dd3d', 'unmeasured', 2, '[[44454,"2b26"]]'),
  A('2026-12-10T08:59:36.000Z', 'isolation', 'spot-aws-12101358-2f88a5b4', 'green', 0, '[[45077,"5c70"]]'),
  A('2026-12-10T09:02:03.000Z', 'isolation', 'spot-aws-12101738-caca5aab', 'unmeasured', 2),
  A('2026-12-10T09:03:11.000Z', 'ratchet', 'spot-aws-12101738-caca5aab', 'green', 0),
  A('2026-12-10T09:06:36.000Z', 'isolation', 'spot-aws-12101738-caca5aab', 'unmeasured', 2, '[[43723,"8512"]]'),
  A('2026-12-10T09:08:13.000Z', 'tsc', 'spot-aws-12101738-bac64348', 'unmeasured', 2, '[[43723,"8512"]]'),
  A('2026-12-10T09:05:00.000Z', 'tsc', 'minih', 'unmeasured', 124),
  A('2026-12-10T09:09:00.000Z', 'tsc', 'minih', 'unmeasured', 124),
].join('\n');
const NOW = Date.parse('2026-12-10T09:15:00.000Z');

const shipped = () => parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8')).check.hostUnmeasuredBench;

test('RED before — without the bench block no host is benched (the 17:38 batch kept taking shards)', () => {
  expect([...benchedColdHosts(LEDGER, 'isolation', undefined, NOW)]).toEqual([]);
});

test('GREEN after — the shipped YAML benches the cold spots for isolation across different cars', () => {
  const bench = shipped();
  expect(bench).toMatchObject({ after: 2, windowMin: 45 });
  expect([...benchedColdHosts(LEDGER, 'isolation', bench, NOW)].sort()).toEqual(['spot-aws-12101738-3199dd3d', 'spot-aws-12101738-caca5aab']);
});

test('per kind — caca5aab ratchet green keeps it for ratchet · one cold tsc attempt is not a streak · a timeout is load, not cold', () => {
  const bench = shipped();
  expect([...benchedColdHosts(LEDGER, 'ratchet', bench, NOW)]).toEqual([]);
  expect([...benchedColdHosts(LEDGER, 'tsc', bench, NOW)]).toEqual([]);
});

test('the window passes → the host is re-probed · a later green clears it', () => {
  const bench = shipped()!;
  expect([...benchedColdHosts(LEDGER, 'isolation', bench, Date.parse('2026-12-10T10:30:00.000Z'))]).toEqual([]);
  const healed = `${LEDGER}\n${A('2026-12-10T09:12:00.000Z', 'isolation', 'spot-aws-12101738-caca5aab', 'green', 0)}`;
  expect([...benchedColdHosts(healed, 'isolation', bench, NOW)]).toEqual(['spot-aws-12101738-3199dd3d']);
});
