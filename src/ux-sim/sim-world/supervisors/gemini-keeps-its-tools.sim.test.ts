import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './gemini-keeps-its-tools.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const s of simWorldScenarios) test(s.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'gemini-tools-'));
  try { expect(await s.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
