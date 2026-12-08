import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './land-customer-name-hold.js';

test('LAND-CUSTOMER-NAME-HOLD: branch commit messages never reach main · named title or added line held «customer-name» · a new commit lands · name never echoed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'name-hold-'));
  const events: unknown[] = [];
  try {
    const r = await simWorldScenarios[0]!.run({ universeRoot: dir, recorder: { event: (_k: string, v: unknown) => { events.push(v); } } } as never);
    expect([r.ok, (r as { diff?: string }).diff ?? '']).toEqual([true, '']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);
