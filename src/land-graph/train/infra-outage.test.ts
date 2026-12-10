import { expect, test } from 'bun:test';
import { createLoopBreaker } from '../no-spin/loop-breaker.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLandTrainPolicy } from './plan.js';
import { INFRA_SUBJECT, isInfraOutage, isTransientRead, noteOutage, releaseAfterOutage } from './infra-outage.js';

// TRAIN-INFRA-OUTAGE-NOT-PR-STRIKE (12-09 23:2x KST): HQ Wi-Fi/DNS loss → every PR «pr unreadable» → 299 loop-backoff rows ·
// 70 cards · strikes up to 7 → after GitHub came back, train.landed stayed 0 behind the backoffs.
const loop = { repeatN: 2, backoffBaseSec: 60, backoffMaxSec: 960, resetAfterSec: 3600, cardOwner: 'TRAIN-MANAGER' };

test('many transient read failures with nothing readable = one outage; a few, or with a readable PR, = per-PR facts', () => {
  const min = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8')).verify?.outageMinPrs;
  expect(min).toBe(3);
  expect(isInfraOutage([1, 2, 3], 0, min)).toBe(true);
  expect(isInfraOutage([1, 2], 0, min)).toBe(false);
  expect(isInfraOutage([1, 2, 3], 1, min)).toBe(false);
  expect(isInfraOutage([1, 1, 1], 0, min)).toBe(false);
  expect(isInfraOutage([1, 2, 3], 0, undefined)).toBe(false);
  expect(isTransientRead('reboard-wait: Pull request commit could not be verified')).toBe(true);
  expect(isTransientRead('intake-skip: pr unreadable')).toBe(true);
  expect(isTransientRead('no GREEN receipt for current head')).toBe(false);
});

test('outage marks the world subject, strikes no PR; the first readable pick releases transient-read backoffs only', () => {
  const rows: Record<string, unknown>[] = [];
  const breaker = createLoopBreaker(() => loop);
  const deps = { breaker, ledger: (r: Record<string, unknown>) => rows.push(r) };
  const t = 1_000_000;
  // strikes that landed before the outage was recognised (and one real per-PR loop)
  for (let i = 0; i < 3; i++) { breaker.strike('car:10', 'intake-skip: pr unreadable', t); breaker.strike('car:11', 'reboard-wait: Pull request commit could not be verified', t); breaker.strike('car:12', 'pretsc-red', t); }
  expect(breaker.blockedUntil('car:10', t)).toBe(breaker.get('car:10')!.until);
  noteOutage(deps, [10, 11, 13], 'pr unreadable', t, 'intake');
  expect(rows.at(-1)).toMatchObject({ event: 'train.infra-outage', where: 'intake', prs: [10, 11, 13] });
  expect(breaker.get(INFRA_SUBJECT)).toBeDefined();
  expect(breaker.get('car:13')).toBeUndefined();
  const released = releaseAfterOutage(deps, [10, 11, 12, 13], t + 5_000);
  expect(released).toEqual([10, 11]);
  expect(breaker.blockedUntil('car:10', t + 5_000)).toBe(0);
  expect(breaker.blockedUntil('car:12', t + 5_000)).toBe(breaker.get('car:12')!.until);
  expect(breaker.get(INFRA_SUBJECT)).toBeUndefined();
  expect(rows.at(-1)).toMatchObject({ event: 'train.infra-recovered', released: [10, 11] });
  // no outage marked → a readable pick releases nothing (a single PR's own repeated unreadable keeps its backoff)
  breaker.strike('car:10', 'intake-skip: pr unreadable', t); breaker.strike('car:10', 'intake-skip: pr unreadable', t);
  expect(releaseAfterOutage(deps, [10], t + 6_000)).toEqual([]);
  expect(breaker.blockedUntil('car:10', t + 6_000)).toBe(breaker.get('car:10')!.until);
});
