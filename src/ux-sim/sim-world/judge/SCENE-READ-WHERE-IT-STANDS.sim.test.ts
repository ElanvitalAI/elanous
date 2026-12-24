import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './SCENE-READ-WHERE-IT-STANDS.js';

test('SCENE-READ-WHERE-IT-STANDS drives the shipped judge round over real git', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scene-stands-test-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never);
    if (!result.ok) console.error(result.diff);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000); // Runner limit only; all assertions compare discrete observations.
