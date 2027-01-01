import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './FU-MAIN-3213A967D40432BF9C1B-18465-REST-OPEN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('prompt stream detaches before explicit cancellation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'prompt-stream-scene-'));
  const events: unknown[] = [];
  const ctx = {
    universeRoot: root,
    seed: 1,
    engine: 'legacy',
    readProduct: () => '',
    recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
  } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{
      name: 'sse.disconnect.proof',
      data: {
        status: 200,
        contentType: true,
        passiveDisconnectAborted: false,
        explicitCancellationAborted: true,
        stopReason: 'aborted',
      },
    }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
