import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PHONE-DIARY.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const one of simWorldScenarios) test(one.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'phone-diary-'));
  try { expect(await one.run({ universeRoot, world: 'nexus', scenarioId: one.id, engine: 'graph', seed: 1 } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
