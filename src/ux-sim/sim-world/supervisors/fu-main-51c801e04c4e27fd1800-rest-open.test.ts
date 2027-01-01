import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fu-main-51c801e04c4e27fd1800-rest-open.js';
import type { SimWorldScenarioContext } from '../types.js';

test('compact regression scene exercises the real pipeline', async () => {
  const root = mkdtempSync(join(tmpdir(), 'compact-scene-'));
  try {
    const events: string[] = [];
    const ctx = { universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['compact.layers-preserve-recovery']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
