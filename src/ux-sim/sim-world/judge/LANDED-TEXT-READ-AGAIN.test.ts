import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './LANDED-TEXT-READ-AGAIN.js';

test('landed text is read again and binds only after a valid answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'landed-text-scene-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: #55043
