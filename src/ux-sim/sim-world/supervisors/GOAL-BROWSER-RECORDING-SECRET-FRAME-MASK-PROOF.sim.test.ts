import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionToMotion } from '../../../browser-motion/session-to-motion.js';
import type { BrowserRecordingFrame } from '../../../browser-motion/recording-mask.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-RECORDING-SECRET-FRAME-MASK-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recording-mask-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ name: 'recording.masked', data: { recordings: 1, maskRows: 3, canaryOcr: 0 } }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('missing classification and malformed regions fail before any export', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recording-mask-invalid-'));
  const frame: BrowserRecordingFrame = { width: 2, height: 2, rgba: new Uint8Array(16), delayMs: 100, masks: [], injection: false };
  try {
    for (const patch of [
      { masks: undefined }, { injection: undefined }, { width: 3 }, { delayMs: NaN },
      { masks: [{ rect: [-1, 0, 2, 2], reason: 'secret' }] },
      { masks: [{ rect: [0, 0, NaN, 2], reason: 'secret' }] },
      { masks: [{ rect: [0, 0, 2, 2], reason: 'unknown' }] },
    ]) {
      await expect(sessionToMotion({ id: 'invalid', steps: [{ id: 'view', sentence: 'View page' }],
        frames: [{ ...frame, ...patch } as BrowserRecordingFrame] }, join(root, 'export'))).rejects.toThrow();
      expect(existsSync(join(root, 'export'))).toBe(false);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
