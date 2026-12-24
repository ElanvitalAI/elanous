import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { liveReadinessGate } from '../kit/host-readiness/index.js';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy } from '../resource-ledger/compact.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { capabilityKpi } from './capability-kpi.js';

const NOW = Date.parse('2026-12-24T00:00:00Z'), TICK = 60_000, DAY = 24 * 60 * TICK;
let root = '', facts: string | undefined;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'cap-kpi-')); facts = process.env.RESOURCE_FACTS_LEDGER; delete process.env.RESOURCE_FACTS_LEDGER; });
afterEach(() => { if (facts !== undefined) process.env.RESOURCE_FACTS_LEDGER = facts; rmSync(root, { recursive: true, force: true }); });

/** One fixed host measured every ten minutes from `from` minutes ago. Its git identity fails between 300 and 280 minutes ago: a gap of 20 minutes. */
function ledger(from: number, skip: (m: number) => boolean = () => false): string {
  const probe = liveReadinessGate(NOW).contract!.checks.get('git_identity');
  const path = resourceLedgerPath(root);
  const row = (by: string, m: number, meta: object, more: object = {}) => ({ event: 'world-actor', at: new Date(NOW - m * TICK).toISOString(), by,
    actor: { id: 'host:sim-a', kind: 'host', mode: 'owner', host: 'sim-a', ...more, meta } });
  const rows: object[] = [row('OP', 3 * 24 * 60, { registryState: 'live', roles: ['impl'] }, { registered: true, owner: 'OP' })];
  for (let m = from; m > 0; m -= 10) {
    if (skip(m)) continue;
    const at = new Date(NOW - m * TICK).toISOString(), ok = !(m <= 300 && m > 280);
    rows.push(row('loop:heal/readiness', m, { readiness: { verdict: 'ready', at, failed: [], passed: ok ? ['git_identity'] : [] },
      capability: { git_identity: { ok, at, probe, last_pass: ok ? at : null, detail: '' } } }));
  }
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, rows.map(r => JSON.stringify(r) + '\n').join(''));
  return path;
}
const kpi = () => capabilityKpi(root, join(root, 'seat'), NOW - DAY, NOW);
const MISSING = 'host measurements missing for part of the window';

test('a whole day gives the gap, before and after the old rows moved to the archive; without the archive it is unknown', () => {
  const path = ledger(24 * 60);
  const live = kpi();
  expect([live.values.cap_gap_age_p50_min, live.warnings.includes(MISSING)]).toEqual([20, false]);
  const shipped = parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'));
  expect(compactResourceLedger(path, { ...shipped, minBytes: 0 }, new Date(NOW)).outcome).toBe('compacted'); // 출처: #54818 the shipped floor is for the large ledger, this one is small
  expect(kpi().values.cap_gap_age_p50_min).toBe(20);
  renameSync(join(dirname(path), 'archive'), join(root, 'lost'));
  const lost = kpi();
  expect([lost.values.cap_gap_age_p50_min, lost.values.cap_gap_resolve_ratio, lost.warnings.includes(MISSING)]).toEqual([null, null, true]);
});

test('a ledger that begins inside the window, and a hole in the middle of it, are unknown', () => {
  ledger(10 * 60);
  expect([kpi().values.cap_gap_age_p50_min, kpi().warnings.includes(MISSING)]).toEqual([null, true]);
  ledger(24 * 60, m => m > 600 && m < 720);
  expect([kpi().values.cap_gap_age_p50_min, kpi().warnings.includes(MISSING)]).toEqual([null, true]);
});
