import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { postFetchRace } from '../../ux-sim/sim-world/supervisors/rail-post-fetch-race.js';

test('rail fetches a concurrent descendant absent at both initial fetches', async () => {
  expect(await postFetchRace(tmpdir())).toEqual({ rc: 0, fetchedAtInstall: true, hostHas: true, pinHas: true, errors: [] });
}, 30_000);

test('rail rejects unrelated and unavailable concurrent installs', async () => {
  for (const mode of ['unrelated', 'unavailable'] as const) {
    const result = await postFetchRace(tmpdir(), mode);
    expect(result.rc).toBe(1);
    expect(result.errors.join(' ')).toContain('installed SHA mismatch');
  }
}, 30_000);
