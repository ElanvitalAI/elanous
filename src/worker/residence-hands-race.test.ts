import { expect, test } from 'bun:test';
import { createResidenceHands, type RunCapsuleBody } from './residence-hands.js';
import type { FleetSpawnInput, FleetDriverPolicy } from './fleet.js';

test('collect waits for in-flight cleanup and preserves the last answer', async () => {
  const driver = createResidenceHands(1, new URL('./residence-hands-race-fixture.ts', import.meta.url))((async () => { throw new Error('unexpected body'); }) as RunCapsuleBody);
  await driver.spawn({} as FleetSpawnInput, {} as FleetDriverPolicy, () => {});
  const cleanup = driver.cleanup!('one', {} as FleetDriverPolicy);
  const duplicate = driver.cleanup!('one', {} as FleetDriverPolicy);
  const collect = driver.collect('one', {} as FleetDriverPolicy, 'done');
  expect(await cleanup as unknown).toEqual({ ok: true });
  expect(await duplicate as unknown).toEqual({ ok: true });
  expect(await collect as unknown).toEqual({ summary: 'finished' });
  expect(await driver.collect('one', {} as FleetDriverPolicy, 'done') as unknown).toEqual({ summary: 'finished' });
});

test('a failed cleanup stays failed for a concurrent collect and can be retried', async () => {
  const driver = createResidenceHands(1, new URL('./residence-hands-race-fixture.ts', import.meta.url))((async () => { throw new Error('unexpected body'); }) as RunCapsuleBody);
  await driver.spawn({ ref: 'broken' } as unknown as FleetSpawnInput, {} as FleetDriverPolicy, () => {});
  const cleanup = driver.cleanup!('broken', {} as FleetDriverPolicy);
  const collect = driver.collect('broken', {} as FleetDriverPolicy, 'done');
  const results = await Promise.allSettled([cleanup, collect]);
  expect(results.map(r => r.status)).toEqual(['rejected', 'rejected']);
  for (const result of results) if (result.status === 'rejected') expect(result.reason.message).toBe('cleanup failed');
  await expect(driver.cleanup!('broken', {} as FleetDriverPolicy)).rejects.toThrow('cleanup failed');
  await expect(driver.collect('missing', {} as FleetDriverPolicy, 'done')).rejects.toThrow('unknown capsule missing');
});
