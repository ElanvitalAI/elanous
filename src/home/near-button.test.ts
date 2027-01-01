import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveHomeButton } from './button.js';
import { nearTick, nearTrial } from './near.js';
import type { DoorSources } from '../device-door/door.js';

test('a Hue button submits its configured sentence from its place', async () => {
  const root = mkdtempSync(join(tmpdir(), 'near-button-'));
  let resolveStart!: (args: unknown[]) => void;
  const started = new Promise<unknown[]>((resolve) => { resolveStart = resolve; });
  try {
    saveHomeButton({ place: 'Bar', press: 'Please make an espresso', hold: 'pause' }, root);
    nearTrial(root, { sensors: {}, buttons: { button: 'Bar' }, open: async (signal) => new ReadableStream({ start(controller) {
      const payload = JSON.stringify([{ type: 'update', data: [{ id: 'button', type: 'button', button: { last_event: 'short_release' } }] }]);
      controller.enqueue(new TextEncoder().encode(`data: ${payload}\n\n`));
      signal.addEventListener('abort', () => controller.close(), { once: true });
    } }) });
    const sources = { start: async (...args: unknown[]) => { resolveStart(args); return 'run'; } } as unknown as DoorSources;
    nearTick({ root, sources }, Date.now, [], () => false);
    // wait-reason: the fake bridge and event consumer run asynchronously.
    const observed = await Promise.race([started, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Expected a button request; observed timeout')), 2000))]); // source: src/ux-sim/sim-world/supervisors/HUE-MOTION-WAKES-THE-SCREEN.ts
    expect(observed).toEqual(['Bar Please make an espresso', 'hue-button', 'Bar']);
  } finally { nearTrial(root); rmSync(root, { recursive: true, force: true }); }
});