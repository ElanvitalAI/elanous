import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadFlowAudit } from '../../../kit/op-mandate/flow-audit.js';
import { flowLedgerPath, runFlowAudit } from '../../../kit/op-mandate/flow-audit-live.js';
import type { SimWorldScenarioContext } from '../types.js';
import { checkFlowAudit, simWorldScenarios } from './OP-ELAN-IDLE-HAND-AUDIT.js';

const ctxOf = (universeRoot: string, events: unknown[] = []) => ({ world: 'supervisors', scenarioId: 'OP-ELAN-IDLE-HAND-AUDIT', seed: 1, engine: 'graph', universeRoot,
  recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5, device: () => { throw new Error('no device'); } }) as unknown as SimWorldScenarioContext;

function withRoot<T>(f: (root: string) => T): T {
  const root = mkdtempSync(join(tmpdir(), 'sim-op-flow-'));
  try { return f(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test('supervisors/OP-ELAN-IDLE-HAND-AUDIT sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/OP-ELAN-IDLE-HAND-AUDIT.yaml'), 'utf8')).toContain('id: OP-ELAN-IDLE-HAND-AUDIT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/OP-ELAN-IDLE-HAND-AUDIT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/OP-ELAN-IDLE-HAND-AUDIT']?.expect).toBe('green');
  expect(simWorldScenarios.map(s => s.id)).toEqual(['OP-ELAN-IDLE-HAND-AUDIT']);
  const events: unknown[] = [];
  const result = await withRoot(u => simWorldScenarios[0]!.run(ctxOf(u, events)));
  expect(result, JSON.stringify(events)).toEqual({ ok: true });
}, 60_000);

test('mutant: no streak memory (the ledger is forgotten each tick) → the sustain window never closes · no dedupe → RED', () => {
  const p = loadFlowAudit();
  const amnesiac: typeof runFlowAudit = (o) => { rmSync(flowLedgerPath(o.root, p), { force: true }); rmSync(join(o.root, 'elan/organs/op/acts.jsonl'), { force: true }); return runFlowAudit(o); };
  expect(withRoot(u => checkFlowAudit(ctxOf(u), amnesiac, p)).ok).toBe(false);
});

test('mutant: no sustain window (orders on the first red tick) → RED', () => {
  const p = loadFlowAudit();
  const eager = { ...p, lands: { ...p.lands, sustain_min: 0 }, idle: { ...p.idle, sustain_min: 0 }, install: { ...p.install, lag_min: 0 } };
  expect(withRoot(u => checkFlowAudit(ctxOf(u), runFlowAudit, eager)).ok).toBe(false);
});

test('mutant: no DSP claim ledger read (claimed seats count as idle) → RED', () => {
  const p = loadFlowAudit();
  const blind: typeof runFlowAudit = (o) => runFlowAudit({ ...o, facts: { ...o.facts, claims: [] } });
  expect(withRoot(u => checkFlowAudit(ctxOf(u), blind, p)).ok).toBe(false);
});
