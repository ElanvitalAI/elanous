import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COREFIX-50674.js';

test('COREFIX-50674 fills the measured seats with landing checks and keeps one comparison per host', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cheap-host-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
