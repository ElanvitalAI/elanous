import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GREEN-BROWSER-WEAVE-PLAY-BREAKPOINT-INPUT-NO-EDIT.js';

test('ops/GREEN-BROWSER-WEAVE-PLAY-BREAKPOINT-INPUT-NO-EDIT', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-play-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120000);
