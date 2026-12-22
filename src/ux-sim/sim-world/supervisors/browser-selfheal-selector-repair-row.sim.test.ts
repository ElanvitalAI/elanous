import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-selfheal-selector-repair-row.js';

test('selector drift succeeds with exactly one durable repair; screen fallback stays available and write failures stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'selector-repair-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: dir, seed: 1,
      recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
