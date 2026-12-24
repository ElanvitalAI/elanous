// This proof covers the shared health ledger retry door, not hourly scheduling.
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { readFedHealthPolicy, readFedHealthRows } from '../../../kit/fed-health-ledger/index.js';
import { postFedHealth } from '../../../kit/fed-health-ledger/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FED-HEALTH-HOURLY-HEAL-PROOF',
  title: 'Federation health shared ledger retains one observation on retry',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'hourly-heal-'));
    const policy = readFedHealthPolicy();
    if (!policy) return { ok: false, reason: 'fed health policy unavailable', diff: 'policy unavailable' };
    const input = { kind: 'observe' as const, from: 'INCIDENT', subject: 'absent:outcome-kpi-breach-unacted@x', body: 'synthetic', id: 'fh:o:hourly-proof' };
    const now = new Date('2026-12-19T00:00:00Z');
    const first = postFedHealth(root, input, now, policy).fresh;
    const retry = postFedHealth(root, input, now, policy).fresh;
    const rows = readFedHealthRows(root, policy).map(r => [r.id, r.kind, r.class, r.severity]);
    ctx.recorder.event('hourly-heal-ledger', { first, retry, rows });
    if (first !== true || retry !== false || JSON.stringify(rows) !== JSON.stringify([['fh:o:hourly-proof', 'observe', 'kpi-unacted', 'P0']])) {
      return { ok: false, reason: 'ledger retry mismatch', diff: JSON.stringify({ first, retry, rows }) };
    }
    return { ok: true };
  },
}];
