import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { workNextStaleSnapshotScenes } from './work-next-stale-snapshot-scenes.js';

for (const scene of workNextStaleSnapshotScenes) {
  test(`${scene.id} — ${scene.title}`, async () => {
    const events: unknown[] = [];
    const ctx = { recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ kind: 'smart-merge:work-next-stale-snapshot', data: { scenario: scene.id, outcome: { ok: true } } }]);
  });
}
