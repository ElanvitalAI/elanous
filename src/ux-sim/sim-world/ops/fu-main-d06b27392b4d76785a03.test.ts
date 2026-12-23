import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-main-d06b27392b4d76785a03.js';

test('recovery scene records a failure and scans the checked-out tests', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'failure-identity-'));
  const events: Array<{ kind: string; data: any }> = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event(kind: string, data: unknown) { events.push({ kind, data }); } },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(events[0]).toEqual({ kind: 'fixture-failure', data: { id: 'D4A17A15EF98C11A8018-0' } });
    expect(events[1]!.kind).toBe('main-scan');
    expect(events[1]!.data.hits).toEqual([]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
