import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REAL-ROAD-HOST-READINESS-GATE.js';

test('real readiness road', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'readiness-scene-'));
  const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'inherited-sentinel';
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event: (name: string, data: unknown) => console.log(name, JSON.stringify(data)) } } as any;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(process.env.ELANOUS_STATE_DIR_SOURCE).toBe('inherited-sentinel');
  } finally {
    if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
    else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 300000);
