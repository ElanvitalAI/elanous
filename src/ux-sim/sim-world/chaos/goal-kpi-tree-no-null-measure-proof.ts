// KPI-TREE-NO-NULL-MEASURE-1 — real elan-ledger against an isolated fake clock and disk.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { parse } from 'yaml';
import {
  appendRxOnce, countKpiReceipts, loadElanLedgerPolicy, readRx, rxPath, sweepRxFile, unmeasuredRx,
} from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-KPI-TREE-NO-NULL-MEASURE-PROOF',
  title: 'Null measures are red, only proof-backed declared receipts count, and legacy rows survive conformity reporting',
  async run(ctx) {
    const now = new Date('2026-12-09T10:00:00.000Z');
    const policy = loadElanLedgerPolicy();
    const path = rxPath(ctx.universeRoot, 'kpi-tree', {}, policy);
    const nodes = [
      { stage: 'OP', owner: 'OP', kpi: 'lands_per_hour', measure: null },
      { stage: 'DOCTOR', owner: 'RUN-DOCTOR', kpi: 're_success_ratio', measure: 're_success_ratio' },
      { stage: 'TRAIN', owner: 'TRAIN-MANAGER', kpi: 'train_capacity', measure: 'train_capacity' },
    ];
    const measures: Record<string, number | null> = { re_success_ratio: null, train_capacity: 4 };
    const unknown = unmeasuredRx(nodes, key => measures[key] ?? null, now, policy);
    const written = appendRxOnce(path, unknown);
    const repeated = appendRxOnce(path, unknown);
    const counts = ['PREGATE-GREEN', 'LAND-COMMIT', 'RX-VERIFIED'];
    const receipts = [
      { kind: 'PREGATE-GREEN', proof: 'receipt:head-abc' },
      { kind: 'LAND-COMMIT', proof: 'commit:abc' },
      { kind: 'RX-VERIFIED', proof: 'rx:17' },
      { kind: 'PREGATE-GREEN', proof: null },
      { kind: 'LAND-COMMIT', proof: '  ' },
      { kind: 'PREGATE-GREEN', proof: 'receipt:bulk', bulk: true },
      { kind: 'RECLASSIFIED', proof: 'receipt:outside-counts' },
    ];
    const flowCount = countKpiReceipts(receipts, counts);
    const noBulkCount = countKpiReceipts(receipts.filter(r => r.bulk !== true), counts);

    // Conformity monkey: run the actual v2 contract schema over two fake elan devices.
    // A deficient device is reported, not thrown, so the following healthy device and legacy reader still run.
    const schema = parse(readFileSync(join(import.meta.dir, '../../../../graphs/_schema/elan-contract.v2.schema.yaml'), 'utf8'));
    const validate = new Ajv2020({ allErrors: true }).compile(schema);
    const healthy = {
      kpi: { target_ref: 'kpi-tree:lands_per_hour', counts: ['PREGATE-GREEN'] },
      perception: { required_inputs: [{ id: 'pregate_waiting', max_age_min: 5 }] },
      triage: { vocabulary: ['unknown', 'stuck'], fix_layer: 'required' },
      actors: { doors: [] }, succession: ['OP'], memory: { write_hook: 'rx-file' },
      brain: { reflex_only: true }, body_scope: ['rx:pregate'],
    };
    const deficient = { ...healthy, brain: undefined, body_scope: undefined };
    const elanPath = join(ctx.universeRoot, 'elans', 'conformity.jsonl');
    mkdirSync(dirname(elanPath), { recursive: true });
    writeFileSync(elanPath, [
      { id: 'deficient', contract: deficient }, { id: 'healthy', contract: healthy },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const conformity = readFileSync(elanPath, 'utf8').trim().split('\n').map(line => {
      const row = JSON.parse(line) as { id: string; contract: object };
      const valid = validate(row.contract);
      const missing = valid ? [] : (validate.errors ?? [])
        .filter(error => error.keyword === 'required')
        .map(error => String(error.params.missingProperty)).sort();
      return [row.id, valid ? 'ok' : missing.join(',')];
    });

    // Existing doctor's disk shape must remain visible to its old reader after the v2 conformity sweep.
    const legacyPath = join(ctx.universeRoot, 'cos', 'prescriptions.jsonl');
    mkdirSync(dirname(legacyPath), { recursive: true });
    writeFileSync(legacyPath, `${JSON.stringify({ id: 'doc-1', issued_by: 'OP', owner: 'GATE-DESK', action: 'drain pregate', due_at: '2026-12-09T11:00:00.000Z', verify: 'kpi:pregate_waiting <= 3', cause_key: 'pregate:stuck', state: 'ongoing', history: [] })}\n`);
    const legacyBefore = readRx(legacyPath)[0];
    const transition = sweepRxFile(legacyPath, new Date('2026-12-09T10:05:00.000Z'), key => key === 'pregate_waiting' ? 2 : null, policy);
    const legacyAfter = readRx(legacyPath)[0];
    const raw = JSON.parse(readFileSync(legacyPath, 'utf8').trim().split('\n').at(-1)!) as Record<string, unknown>;
    const observed = {
      unknownIds: written.map(row => row.id).sort(),
      unknownOpen: readRx(path).filter(row => row.status === 'open').length,
      duplicateWrites: repeated.length,
      flowCount, noBulkCount, conformity,
      legacy: [legacyBefore?.actor, legacyBefore?.status, transition[0]?.to, legacyAfter?.status, raw.owner, raw.action, raw.cause_key],
    };
    ctx.recorder.step('kpi-tree-ledger');
    ctx.recorder.event('simkit.metric', { unknown: observed.unknownOpen, flow: flowCount, bulkIncrement: flowCount - noBulkCount });
    ctx.recorder.event('kpi.conformity', { ...observed });
    // Independent literals: do not derive the expectation from product output or the fixture's counts.
    const expected = {
      unknownIds: ['unmeasured:lands_per_hour:2026-12-09', 'unmeasured:re_success_ratio:2026-12-09'],
      unknownOpen: 2, duplicateWrites: 0, flowCount: 3, noBulkCount: 3,
      conformity: [['deficient', 'body_scope,brain'], ['healthy', 'ok']],
      legacy: ['GATE-DESK', 'assigned', 'verified', 'verified', 'GATE-DESK', 'drain pregate', 'pregate:stuck'],
    };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`, reason: 'kpi-conformity-mismatch' };
  },
}];
