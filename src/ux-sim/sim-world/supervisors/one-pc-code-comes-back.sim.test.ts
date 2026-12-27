import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './one-pc-code-comes-back.js';

test('a one-PC code comes back to its PC with its spend, and never to a withdrawn seat', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'one-pc-code-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
