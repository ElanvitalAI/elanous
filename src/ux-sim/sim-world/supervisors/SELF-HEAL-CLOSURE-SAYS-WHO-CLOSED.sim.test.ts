import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SELF-HEAL-CLOSURE-SAYS-WHO-CLOSED.js';
test('host pass and self-healing KPI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'self-heal-scene-'));
  try { await simWorldScenarios[0]!.run({ universeRoot: root } as SimWorldScenarioContext); }
  finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
