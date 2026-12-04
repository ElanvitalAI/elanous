import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resourceLedgerCloudAudit } from './cloud-lifecycle-audit.js';
import { readResourceLedger } from './resource-ledger.js';

test('records requested and confirmed fake cloud actions and rejects malformed rows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cloud-audit-'));
  try {
    const path = join(dir, 'ledger.jsonl');
    const audit = resourceLedgerCloudAudit(path);
    const event = { host: 'fake-vm', action: 'start' as const, phase: 'requested' as const, at: 1700000000000,
      actor: 'RES', reason: 'synthetic capacity', state: 'stopped' as const, hourlyUsd: 0.5 };
    await audit(event);
    await audit({ ...event, phase: 'confirmed', state: 'running' });
    const rows = readResourceLedger(path);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ event: 'cloud-lifecycle', host: 'fake-vm', actor: 'RES', phase: 'requested', hourlyUsd: 0.5 });
    expect(rows[1]).toMatchObject({ event: 'cloud-lifecycle', phase: 'confirmed', state: 'running' });
    await expect(audit({ ...event, hourlyUsd: -1 })).rejects.toThrow();
    expect(readResourceLedger(path)).toHaveLength(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
