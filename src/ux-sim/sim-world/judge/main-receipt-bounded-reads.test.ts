import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './main-receipt-bounded-reads.js';

test('C1 C2 E1 U1 join the real two-server receipt to the judge with equal 30/300 read counts', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'sc-1527-joined-test-'));
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as never);
    if (!result.ok) console.error(result.diff);
    expect(result).toEqual({ ok: true });
    expect(events.filter(e => e.name === 'judge.main-receipt-bounded-reads')).toHaveLength(4);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
