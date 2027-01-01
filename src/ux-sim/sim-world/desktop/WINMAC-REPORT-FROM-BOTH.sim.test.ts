import { describe, expect, test } from 'bun:test';
import { simWorldScenarios } from './WINMAC-REPORT-FROM-BOTH.js';

describe('WINMAC-REPORT-FROM-BOTH', () => {
  for (const seed of [1, 2, 3]) test(`seed ${seed}`, async () => {
    const result = await simWorldScenarios[0]!.run({
      world: 'desktop', scenarioId: 'WINMAC-REPORT-FROM-BOTH', engine: 'legacy', seed,
      universeRoot: `${process.env.TMPDIR ?? '/tmp'}/winmac-report-${seed}`,
      random: () => seed / 3, recorder: { event() {} },
    } as never);
    expect(result).toEqual({ ok: true });
  });
});
