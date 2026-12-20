import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { runRelease, simWorldScenarios } from './ATELIER-MOTION-RELEASE-TAIL.js';

for (const partial of [false, true]) test('ATELIER-MOTION-RELEASE-TAIL: one OP link, three advisory skips, partial=' + partial, async () => {
  const scenario = simWorldScenarios[0]!;
  const events: unknown[] = [];
  const recorder = { event(kind: string, data: unknown) { if (kind === 'showcase.release') events.push(data); } } as unknown as SimWorldScenarioContext['recorder'];
  const ctx: SimWorldScenarioContext = { world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('no device'); }, recorder };
  expect(await (partial ? runRelease(ctx, true) : scenario.run(ctx))).toEqual({ ok: true });
  expect(events).toMatchObject([{
    messages: [{ chat_id: '123', text: 'https://storage.invalid/private?signature=synthetic', protect_content: true }],
    results: [{ link: 'https://storage.invalid/private', features: [
      'Export project canvases as PNG images', 'Open drafts from result cards', 'View GLB files in the 3D viewer',
    ] }, { videos: 0 }, { videos: 0 }, { videos: 0 }],
  }]);
}, 60000);
