import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './release-desktop-not-behind-notes.js';
import type { SimWorldScenarioContext } from '../types.js';

test('release ledger keeps desktop close to publish', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-publish-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(root, { recursive: true, force: true }); }
});
