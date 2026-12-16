import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './review-waiting-stuck-split.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('REVIEW-WAITING-STUCK-SPLIT-MIXED judge scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rw-stuck-judge-'));
  roots.push(universeRoot);
  const scene = simWorldScenarios[0]!;
  expect(scene.id).toBe('REVIEW-WAITING-STUCK-SPLIT-MIXED');
  const events: { name: string; fields: Record<string, unknown> }[] = [];
  const out = await scene.run({
    universeRoot, seed: 0, world: 'judge', scenarioId: scene.id, engine: 'legacy', random: () => 0,
    recorder: { event: (name: string, fields: Record<string, unknown>) => { events.push({ name, fields }); } },
    device: () => { throw new Error('no device'); },
  } as unknown as Parameters<typeof scene.run>[0]);
  expect(out).toEqual({ ok: true });
  expect(events.some(e => e.name === 'review-loop:stuck-split' && e.fields.review_waiting === 1 && e.fields.review_stuck === 1)).toBe(true);
});
