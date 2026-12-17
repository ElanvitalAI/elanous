import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogStore } from '../../mss/logging/log-store.js';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { scanSecretExposures } from './secret-exposure-scan.js';

test('intake identifiers are ignored but real credential shapes remain candidates', () => {
  const root = mkdtempSync(join(tmpdir(), 'scan-test-'));
  const logs = new LogStore(join(root, 'logs/logs.db'));
  const now = new Date('2026-12-10T12:00:00Z');
  const decisions = new DecisionLedger({ stateDir: root });
  const deps = { stateRoot: root, logs, decisions, context: () => [], now: () => now };
  const add = (note: string) => logs.insertBatch([{ rec: { ts: now.toISOString(), category: 'intake', event: 'intake.check', data: { note } }, surface: 'nexus' }]);
  try {
    add('patterns token:provider-catalog');
    add('patterns token:gemini-nano-banana-3');
    add('patterns token:provider_catalog_name and token:aaaaaaaaaaaaaaaa');
    expect(scanSecretExposures({ publish: true }, deps)).toEqual({ mode: 'publish', candidates: [], raised: 0 });
    expect(decisions.list({ status: 'all' })).toEqual([]);
    add('token=Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56');
    expect(scanSecretExposures({}, deps).candidates).toEqual([{ store: 'logs', rowId: '4', kind: 'key', prefix: 'Ab12', length: 32 }]);
    for (const note of [
      'sk-' + 'A'.repeat(16), 'xai-' + 'B'.repeat(20), 'ghp_' + 'C'.repeat(12),
      'AKIA' + 'D'.repeat(16), 'AIza' + 'E'.repeat(35), 'Bearer ' + 'F'.repeat(12),
      '-----BEGIN PRIVATE KEY-----', 'api_key=Ab12Cd34Ef56Gh78',
    ]) add(note);
    expect(scanSecretExposures({}, deps).candidates.sort((a, b) => Number(a.rowId) - Number(b.rowId)).map(c => c.kind)).toEqual([
      'key', 'token-prefix', 'token-prefix', 'token-prefix', 'token-prefix', 'token-prefix', 'bearer', 'private-key', 'key',
    ]);
    expect(JSON.stringify(scanSecretExposures({}, deps))).not.toContain('Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56');
  } finally { logs.close(); rmSync(root, { recursive: true, force: true }); }
});
