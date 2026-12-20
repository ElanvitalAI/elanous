import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './hq-return-local-1900-2.js';

test('mshq promotion completes six steps against synthetic devices', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-return-local-'));
  const events: unknown[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { step() {}, event(_name: string, value: unknown) { events.push(value); } },
      // a partial context: this scene reads only universeRoot and the recorder
    } as unknown as Parameters<(typeof simWorldScenarios)[number]['run']>[0]);
    expect(result.ok).toBe(true);
    expect(events).toEqual([expect.objectContaining({ target: 'mshq', completed: expect.arrayContaining([expect.objectContaining({ step: '⑥ steward rescue', status: 'done' })]), ok: true })]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
