import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { workNextStaleSnapshotScenes } from './work-next-stale-snapshot-scenes.js';

for (const scene of workNextStaleSnapshotScenes) {
  test(`${scene.id} — ${scene.title}`, async () => {
    expect(await scene.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
  });
}
