import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './enterprise-company-code-join.js';

test('enterprise-company-code-join exercises the real member routes and ledger in an isolated universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'enterprise-company-code-join-'));
  const statuses: string[] = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event: (_name: string, data: { status: string }) => statuses.push(data.status) },
    } as never);
    expect(outcome).toEqual({ ok: true });
    expect(statuses).toEqual(['confirmed', 'failed', 'cannot confirm', 'empty', 'invalid']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
