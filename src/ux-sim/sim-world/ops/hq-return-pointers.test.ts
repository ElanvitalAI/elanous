import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './hq-return-pointers.js';
import type { SimWorldScenarioContext } from '../types.js';

test('HQ return scene exercises production file writes and fail-closed readback', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-return-'));
  const evidence: unknown[] = [];
  const ctx = { universeRoot, recorder: { step() {}, event(_name: string, data: unknown) { evidence.push(data); } } } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(evidence).toMatchObject([
      { fault: 'none', ok: true }, { fault: 'remote-read', ok: false }, { fault: 'write', ok: false },
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
