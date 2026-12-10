// KPI-TREE-NO-NULL-MEASURE sim (ELAN-V2 V2 · «unknown = red») — the shipped liaison-map KPI tree on a synthetic situation, fake clock.
//   NULL      a node with `measure: null` (re_success_ratio) and a node whose measure reads null (greens_per_hour) each open one Rx to the owner
//   MEASURED  a node whose measure reads a number (lands_per_hour) opens nothing
//   ONCE      the same day opens nothing new
//   CLOCK     measured later → verified · a day still unmeasured → the chain (OP → DIRECTOR)
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadElanLedgerPolicy, readRx, rxPath } from '../elan-ledger/index.js';
import { loadLiaisonMap } from './index.js';
import { unmeasuredKpiRx } from './live.js';

const T0 = new Date('2026-12-09T10:00:00.000Z');
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('the shipped KPI tree: null measures open one Rx each to their owner, once a day, and the same read sweeps them', () => {
  const root = mkdtempSync(join(tmpdir(), 'kpi-null-')); roots.push(root);
  const stages = loadLiaisonMap()!.kpiTree.stages;
  const re = stages.find(s => s.kpi === 're_success_ratio')!;
  expect(re.measure).toBeNull();
  const situation = { landsPerH: 21, greensPerH: null };
  const opened = unmeasuredKpiRx(root, situation, T0);
  const file = rxPath(root, 'kpi-tree', {}, loadElanLedgerPolicy());
  const rows = readRx(file);
  expect(opened).toBe(rows.length);
  expect(rows.some(r => r.kpi === 'lands_per_hour')).toBe(false);
  expect(rows.find(r => r.kpi === 're_success_ratio')).toMatchObject({ actor: re.owner || 'OP', door: 'kpi.measure.connect', status: 'open', verify: 're_success_ratio measured',
    symptom: `unmeasured: ${re.stage} · measure: null on the KPI tree` });
  expect(rows.find(r => r.kpi === 'greens_per_hour')?.symptom).toBe('unmeasured: 판정 · measure greensPerH read null');
  // every unmeasured node of the tree is in the ledger — none passes silently
  expect(rows.length).toBe(stages.filter(s => s.kpi && !(s.measure && typeof (situation as Record<string, unknown>)[s.measure] === 'number')).length);

  expect(unmeasuredKpiRx(root, situation, new Date(T0.getTime() + 60_000))).toBe(0);

  unmeasuredKpiRx(root, { landsPerH: 21, greensPerH: 9 }, new Date(T0.getTime() + 2 * 60_000));
  expect(readRx(file).find(r => r.kpi === 'greens_per_hour')?.status).toBe('verified');
  unmeasuredKpiRx(root, { landsPerH: 21, greensPerH: 9 }, new Date(T0.getTime() + 24 * 3_600_000 + 60_000));
  const after = readRx(file).find(r => r.id === 'unmeasured:re_success_ratio:2026-12-09')!;
  expect([after.status, after.actor]).toEqual(['handoff', re.owner === 'OP' ? 'DIRECTOR' : 'OP']);
});
