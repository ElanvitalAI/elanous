import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './hq-relay-pin-pace-aware.js';

test('live pin facts skip capped agy and actual relay fallback follows full seats', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'relay-pace-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (_name: string, value: unknown) => events.push(value) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
