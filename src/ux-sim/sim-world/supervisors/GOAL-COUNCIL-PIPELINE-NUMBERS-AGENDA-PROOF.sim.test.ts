import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-COUNCIL-PIPELINE-NUMBERS-AGENDA-PROOF.js';

test('pipeline agenda through both council ticks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'council-board-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
