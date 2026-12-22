import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './browser-bookmark-history-memory.js';
import type { SimWorldScenarioContext } from '../types.js';

test('task-labelled browser visits reach persistent local recall through the real CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-recall-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
