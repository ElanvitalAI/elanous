import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './PROMISE-KEPT-FU-EDGE-PLUGIN-INTERNAL-JOBS-LEAVE-REST-W3.js';

test('keeps the FU edge promise for seeds 1..3', async () => {
  const savedBase = process.env.ELANOUS_SIMKIT_PORT_BASE;
  const savedCount = process.env.ELANOUS_SIMKIT_PORT_COUNT;
  try {
    for (const seed of [1, 2, 3]) {
      process.env.ELANOUS_SIMKIT_PORT_BASE = String(46400 + seed * 10);
      process.env.ELANOUS_SIMKIT_PORT_COUNT = '4';
      const events: Array<{ name: string; value: Record<string, unknown> | undefined }> = [];
      const result = await simWorldScenarios[0]!.run({
        universeRoot: mkdtempSync(join(tmpdir(), `promise-kept-fu-${seed}-`)),
        seed,
        engine: 'legacy',
        recorder: { event(name: string, value: Record<string, unknown> | undefined) { events.push({ name, value }); } },
      } as never);
      expect(result).toEqual({ ok: true });
      const screen = events.find(event => event.name === 'promise-kept-fu-edge-plugin-internal-jobs-leave-rest-w3');
      expect(screen?.value).toMatchObject({ screenRows: ['ordinary-plugin'], internalJobsAbsent: true });
    }
  } finally {
    if (savedBase === undefined) delete process.env.ELANOUS_SIMKIT_PORT_BASE;
    else process.env.ELANOUS_SIMKIT_PORT_BASE = savedBase;
    if (savedCount === undefined) delete process.env.ELANOUS_SIMKIT_PORT_COUNT;
    else process.env.ELANOUS_SIMKIT_PORT_COUNT = savedCount;
  }
});
