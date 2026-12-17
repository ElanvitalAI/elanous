import { join } from 'node:path';
import { LogStore } from '../../../mss/logging/log-store.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { scanSecretExposures } from '../../../kit/guard/secret-exposure-scan.js';
import { judgeKeys } from '../../../guardian-agent/keys.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SECRET-SCAN-KEY-FALSE-POSITIVE',
  title: 'Intake identifiers do not raise secret exposure cards',
  async run(ctx) {
    const now = new Date('2026-12-10T12:00:00Z');
    const logs = new LogStore(join(ctx.universeRoot, 'logs/logs.db'));
    const decisions = new DecisionLedger({ stateDir: ctx.universeRoot });
    const deps = { stateRoot: ctx.universeRoot, logs, decisions, context: () => [], now: () => now };
    const add = (note: string) => logs.insertBatch([{ rec: { ts: now.toISOString(), category: 'intake', event: 'intake.check', data: { note } }, surface: 'nexus' }]);
    try {
      add('patterns token:provider-catalog');
      add('patterns token:gemini-nano-banana-3');
      add('patterns token:provider_catalog_name');
      const clean = scanSecretExposures({ publish: true }, deps);
      if (clean.candidates.length !== 0 || clean.raised !== 0 || decisions.list({ status: 'all' }).length !== 0 || !judgeKeys([], clean.candidates).value.endsWith('노출 0'))
        return simWorldFailure('intake identifiers raised exposure', 'expected zero candidates and cards');
      add('token=Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56');
      for (const note of ['sk-' + 'A'.repeat(16), 'xai-' + 'B'.repeat(20), 'ghp_' + 'C'.repeat(12), 'AKIA' + 'D'.repeat(16), 'AIza' + 'E'.repeat(35), 'Bearer ' + 'F'.repeat(12), '-----BEGIN PRIVATE KEY-----', 'api_key=Ab12Cd34Ef56Gh78']) add(note);
      const found = scanSecretExposures({}, deps).candidates.sort((a, b) => Number(a.rowId) - Number(b.rowId));
      if (JSON.stringify(found[0]) !== JSON.stringify({ store: 'logs', rowId: '4', kind: 'key', prefix: 'Ab12', length: 32 }) ||
        found.map(c => c.kind).join(',') !== 'key,token-prefix,token-prefix,token-prefix,token-prefix,token-prefix,bearer,private-key,key')
        return simWorldFailure('credential detection regressed', 'expected nine metadata-only candidates');
      ctx.recorder.event('secret-scan', { cleanCandidates: 0, credentialCandidates: found.length });
      return { ok: true };
    } finally { logs.close(); }
  },
}];
