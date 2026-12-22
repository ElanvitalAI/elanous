import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './mission-run-refuse-missing-body.js';

test('a mission whose body cannot start is refused, a dead one is failed, and none is replaced unasked', async () => {
  const universeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'mission-body-')));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot, recorder: { event: (_: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
