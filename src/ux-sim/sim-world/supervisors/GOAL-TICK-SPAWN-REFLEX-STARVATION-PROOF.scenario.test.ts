import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-TICK-SPAWN-REFLEX-STARVATION-PROOF.js';

test('the scene exercises a short-share refusal and a long launch through tickTriggers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tick-reflex-scene-'));
  try {
    const recorded: Array<{ kind: string; data: any }> = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (kind: string, data: unknown) => recorded.push({ kind, data }) } } as never);
    expect(result).toEqual({ ok: true });
    const tick = (id: string) => recorded.find(e => e.kind === 'short-share-tick' && e.data.id === id)?.data.events;
    expect(tick('short-overflow')).toContainEqual(expect.objectContaining({ graphId: 'short-overflow', event: 'deferred', detail: expect.stringContaining('run_concurrency.short_share:') }));
    expect(tick('long-with-room')).toContainEqual(expect.objectContaining({ graphId: 'long-with-room', event: 'launched' }));
    expect(recorded.find(e => e.kind === 'dispatch')?.data.launched).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
