import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './train-stall-watchdog-scan.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the real isolated CLI interrupts a synchronous GREEN scan', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-stall-scene-'));
  const events: unknown[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([expect.objectContaining({ exitCode: 75, rows: 1, queue: 'preserved' })]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
