// elan-ledger sim — ELAN-V2 RX-LEDGER ⊕ KNOB-LEDGER ⊕ KPI-TREE-NO-NULL-MEASURE on a fake clock (no wall time · no network).
//   RX        verify true → verified · due passes → the next succession address the same tick · chain spent → escalated
//   LEGACY    the doctor/COS row and the organ row on disk fold into the same Rx (their files and fields stay)
//   KNOB      clamp on write · verify_at: revert_if false → kept · true / unmeasured → reverted · 2 reverted in a row → frozen ⊕ parent Rx
//   UNMEASURED  measure null and a measure that reads null → one Rx per owner·kpi·day · measured later → verified
//   POLICY    the repo policy parses · every family keeps its current file
import { describe, expect, test } from 'bun:test';
import { organId } from '../../loop-agent/organ-id.js';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  appendKnob, appendRx, appendRxOnce, knobChange, knobPath, loadElanLedgerPolicy, readKnobs, readRx, rxPath, rxRow, sweepKnobs, sweepRx,
  sweepRxFile, unmeasuredRx, countKpiReceipts, run,
} from './index.js';

const P = loadElanLedgerPolicy();
const T0 = new Date('2026-12-09T10:00:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const root = () => mkdtempSync(join(tmpdir(), 'elan-ledger-'));
const reads = (m: Record<string, number | null>) => (k: string) => (k in m ? m[k]! : null);

describe('RX real entry on a fake universe', () => {
  test('triage persists the complete literal prescription and verifies the recorded outcome', async () => {
    const universeRoot = root();
    const home = join(universeRoot, 'loop-agents/train-manager');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'last-tick.json'), '{"at":"2026-12-09T09:59:00.000Z"}');
    const out = await run({
      universeRoot, family: 'default', vars: { elan: 'train-manager' }, now: T0,
      read: kpi => kpi === 'lands_per_hour' ? 24 : null,
      triage: [{ id: 'rx-land-1', elan: 'DOCTOR', kpi: 'lands_per_hour', symptom: 'land stage red',
        actor: 'role:TRAIN-MANAGER/park', door: 'land.park', due: '2026-12-09T10:20:00.000Z',
        verify: 'lands_per_hour >= 22', succession: ['TRAIN-MANAGER-DEPUTY'], treg: 'none' }],
      outcomes: [{ rx: 'rx-land-1', by: 'TRAIN-MANAGER-DEPUTY', outcome: 'done' }],
    });
    const expected = {
      kind: 'rx', id: 'rx-land-1', elan: 'DOCTOR', kpi: 'lands_per_hour', symptom: 'land stage red',
      actor: 'role:TRAIN-MANAGER/park', door: 'land.park', due: '2026-12-09T10:20:00.000Z',
      verify: 'lands_per_hour >= 22', succession: ['TRAIN-MANAGER-DEPUTY', 'OP', 'DIRECTOR'],
      step: 0, status: 'open', at: '2026-12-09T10:00:00.000Z', treg: 'none',
    } as const;
    expect(out.prescriptions).toEqual([expected]);
    expect(out.outcomes[0]?.status).toBe('done');
    expect(out.steps.map(s => [s.id, s.to])).toEqual([['rx-land-1', 'verified']]);
    const ledger = join(universeRoot, 'elan/train-manager/rx.jsonl');
    const written = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    // OWNER-BODY-RESOLVE: the stored row names the body that receives it
    expect(written[0]).toEqual({ ...expected, resolved_body: 'TRAIN-MANAGER', resolved_via: 'self' });
    expect(written[1]).toMatchObject({
      id: 'rx-land-1', status: 'done', actor: 'role:TRAIN-MANAGER/park', why: 'TRAIN-MANAGER-DEPUTY: done',
      resolved_body: 'TRAIN-MANAGER', resolved_via: 'self',
    });
    expect(written[2]).toMatchObject({ status: 'verified', resolved_body: 'TRAIN-MANAGER', resolved_via: 'self' });
    expect(readRx(ledger)[0]?.status).toBe('verified');
  });
});

describe('RX', () => {
  const rx = rxRow({ id: 'rx-1', elan: 'OP', kpi: 'lands_per_hour', symptom: 'land stage red', actor: 'TRAIN-MANAGER', door: 'land.park',
    due: at(20).toISOString(), verify: 'lands_per_hour >= 22', succession: ['TRAIN-MANAGER-DEPUTY', 'TRAIN-MANAGER'] }, T0, P);

  test('the chain gets the policy tail, never names its own actor, and ends at OP · DIRECTOR', () => {
    expect(rx.succession).toEqual(['TRAIN-MANAGER-DEPUTY', 'OP', 'DIRECTOR']);
    expect([rx.status, rx.step]).toEqual(['open', 0]);
  });
  test('a row missing its door is refused', () => {
    expect(() => rxRow({ ...rx, door: '' }, T0, P)).toThrow('door required');
  });
  test('verify true before due → verified', () => {
    const s = sweepRx([rx], at(10), reads({ lands_per_hour: 23 }), P);
    expect(s.map(x => [x.to, x.row.actor])).toEqual([['verified', 'TRAIN-MANAGER']]);
  });
  test('before due and not yet true → nothing moves', () => {
    expect(sweepRx([rx], at(10), reads({ lands_per_hour: 12 }), P)).toEqual([]);
  });
  test('due passes → succession fires the same tick · each miss climbs · spent chain escalates', () => {
    const file = join(root(), 'rx.jsonl');
    appendRx(file, [rx]);
    const low = reads({ lands_per_hour: 12 });
    const s1 = sweepRxFile(file, at(21), low, P);
    expect(s1.map(x => [x.to, x.row.actor, x.row.step, x.row.due])).toEqual([['handoff', 'TRAIN-MANAGER-DEPUTY', 1, at(51).toISOString()]]);
    expect(s1[0]!.row.why).toContain('verify false: lands_per_hour >= 22');
    expect(sweepRxFile(file, at(40), low, P)).toEqual([]);
    expect(sweepRxFile(file, at(52), low, P).map(x => x.row.actor)).toEqual(['OP']);
    expect(sweepRxFile(file, at(83), reads({}), P).map(x => [x.row.actor, x.row.why?.includes('lands_per_hour unmeasured')])).toEqual([['DIRECTOR', true]]);
    expect(sweepRxFile(file, at(114), low, P).map(x => x.to)).toEqual(['escalated']);
    expect(sweepRxFile(file, at(200), low, P)).toEqual([]);
    expect(readRx(file).map(r => [r.id, r.status])).toEqual([['rx-1', 'escalated']]);
  });
  test('appendRxOnce writes an id once', () => {
    const file = join(root(), 'rx.jsonl');
    expect(appendRxOnce(file, [rx]).length).toBe(1);
    expect(appendRxOnce(file, [rx]).length).toBe(0);
  });
});

describe('LEGACY', () => {
  test('the doctor/COS snapshot row and the organ row fold into one Rx shape', () => {
    const file = join(root(), 'mixed.jsonl');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, [
      JSON.stringify({ id: 'doc-1', issued_by: 'OP', owner: 'GATE-DESK', action: 'drain pregate', due_at: at(30).toISOString(), verify: 'kpi:pregate_waiting <= 3', cause_key: 'pregate:stuck', state: 'ongoing', history: [] }),
      JSON.stringify({ id: 'cos-1', owner: 'TRAIN-MANAGER', deputy: 'JUDGE-BUTLER', dueAt: at(30).toISOString(), verify: 'landing count >= 1', status: 'handed', missed: 2, at: T0.toISOString() }),
      JSON.stringify({ at: T0.toISOString(), organ: 'mk', unit: 'MK-11@0.4.10', since: '2026-12-09T06:00:00.000Z', owner: 'DSP', door: 'eln work next --seat MK', due: at(60).toISOString(), verify: 'oldest_cell_wait_min <= 1440' }),
      '{torn',
    ].join('\n') + '\n');
    expect(readRx(file).map(r => [r.id, r.elan, r.kpi, r.actor, r.door, r.status, r.succession.join('>')])).toEqual([
      ['doc-1', 'OP', 'pregate_waiting', 'GATE-DESK', 'drain pregate', 'assigned', ''],
      // Legacy deputy aliases are resolved to the current organ before routing.
      ['cos-1', '?', '?', 'TRAIN-MANAGER', '?', 'handoff', 'REVIEW-LOOP>OP'],
      ['mk:MK-11@0.4.10@2026-12-09T06:00:00.000Z', 'mk', 'oldest_cell_wait_min', 'DSP', 'eln work next --seat MK', 'open', ''],
    ]);
    expect(sweepRx(readRx(file), at(5), reads({ pregate_waiting: 2 }), P).map(x => [x.id, x.to])).toEqual([['doc-1', 'verified']]);
    // a swept step keeps the writer's own fields on its line (the organ's once-per-head reader still sees unit · since)
    sweepRxFile(file, at(61), reads({ oldest_cell_wait_min: 2000 }), P);
    const last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').pop()!) as Record<string, unknown>;
    expect([last.unit, last.since, last.organ, last.actor, last.status]).toEqual(['MK-11@0.4.10', '2026-12-09T06:00:00.000Z', 'mk', 'OP', 'handoff']);
  });
});

describe('KNOB', () => {
  const base = { elan: 'TRAIN-MANAGER', knob: 'train.max_cars', clamp: [1, 8] as [number, number], reason: 'rx-1', revert_if: 'lands_per_hour <= 12' };

  test('the write door clamps the new value', () => {
    const r = knobChange({ ...base, from: 6, to: 20, verify_at: at(60).toISOString() }, [], T0, P.knob.freezeTtlMin);
    expect(r.expected).toBe('lands_per_hour > 12');
    expect([r.to, r.clamped, r.status]).toEqual([8, true, 'applied']);
  });
  test('verify_at: revert_if false → kept · true → reverted (value back) · before verify_at nothing', () => {
    const r = knobChange({ ...base, from: 4, to: 6, verify_at: at(60).toISOString() }, [], T0, P.knob.freezeTtlMin);
    expect(sweepKnobs([r], at(30), reads({ lands_per_hour: 10 }), P, () => 'OP').rows).toEqual([]);
    expect(sweepKnobs([r], at(60), reads({ lands_per_hour: 18 }), P, () => 'OP').rows.map(x => x.status)).toEqual(['kept']);
    const rev = sweepKnobs([r], at(60), reads({ lands_per_hour: 12 }), P, () => 'OP');
    expect([rev.rows.map(x => x.status), rev.reverts, rev.escalations]).toEqual([['reverted'], [{ elan: 'TRAIN-MANAGER', knob: 'train.max_cars', to: 4 }], []]);
  });
  test('unmeasured at verify_at is no effect → reverted', () => {
    const r = knobChange({ ...base, from: 4, to: 6, verify_at: at(60).toISOString() }, [], T0, P.knob.freezeTtlMin);
    const s = sweepKnobs([r], at(61), reads({}), P, () => 'OP');
    expect([s.rows[0]?.status, s.rows[0]?.why]).toEqual(['reverted', 'lands_per_hour unmeasured at verify_at (unknown is no effect)']);
  });
  test('two no-effect changes in a row freeze the knob, escalate to the parent, and refuse the next write', () => {
    const file = knobPath(root(), 'TRAIN-MANAGER', P);
    const low = reads({ lands_per_hour: 10 });
    const c1 = knobChange({ ...base, from: 4, to: 6, verify_at: at(60).toISOString() }, readKnobs(file), T0, P.knob.freezeTtlMin); appendKnob(file, [c1]);
    const s1 = sweepKnobs(readKnobs(file), at(60), low, P, () => 'OP'); appendKnob(file, s1.rows);
    expect(s1.escalations).toEqual([]);
    const c2 = knobChange({ ...base, from: 4, to: 8, verify_at: at(120).toISOString() }, readKnobs(file), at(61), P.knob.freezeTtlMin); appendKnob(file, [c2]);
    const s2 = sweepKnobs(readKnobs(file), at(120), low, P, e => (e === 'TRAIN-MANAGER' ? 'OP' : 'DIRECTOR')); appendKnob(file, s2.rows);
    expect(s2.rows.map(x => x.status)).toEqual(['reverted', 'frozen']);
    expect(s2.escalations.map(x => [x.actor, x.door, x.symptom.startsWith('knob train.max_cars frozen: 2 changes with no effect (4→6 · 4→8)')])).toEqual([['OP', 'knob.unfreeze-or-restructure', true]]);
    expect(() => knobChange({ ...base, from: 4, to: 5, verify_at: at(200).toISOString() }, readKnobs(file), at(130), P.knob.freezeTtlMin)).toThrow('is frozen');
  });
  test('a kept change between two reverts does not freeze', () => {
    const low = reads({ lands_per_hour: 10 }); const hi = reads({ lands_per_hour: 20 });
    let ledger = [knobChange({ ...base, from: 4, to: 6, verify_at: at(60).toISOString() }, [], T0, P.knob.freezeTtlMin)];
    ledger = [...ledger, ...sweepKnobs(ledger, at(60), low, P, () => 'OP').rows];
    ledger = [...ledger, knobChange({ ...base, from: 4, to: 5, verify_at: at(120).toISOString() }, ledger, at(61), P.knob.freezeTtlMin)];
    ledger = [...ledger, ...sweepKnobs(ledger, at(120), hi, P, () => 'OP').rows];
    ledger = [...ledger, knobChange({ ...base, from: 5, to: 7, verify_at: at(180).toISOString() }, ledger, at(121), P.knob.freezeTtlMin)];
    const s = sweepKnobs(ledger, at(180), low, P, () => 'OP');
    expect([s.rows.map(x => x.status), s.escalations.length]).toEqual([['reverted'], 0]);
  });
});

describe('UNMEASURED', () => {
  const nodes = [
    { stage: '착지', owner: 'TRAIN-MANAGER', kpi: 'lands_per_hour', measure: 'landsPerH' },
    { stage: '구현', owner: 'RUN-DOCTOR', kpi: 're_success_ratio', measure: null },
    { stage: '병목', owner: '', kpi: 'bottleneck_detect_to_prescription_min', measure: 'detectToRxMin' },
  ];
  test('measure null and a measure that reads null each open one Rx to the owner (ownerless → OP) · a measured node passes', () => {
    const r = unmeasuredRx(nodes, m => ({ landsPerH: 21, detectToRxMin: null } as Record<string, unknown>)[m], T0, P);
    expect(r.map(x => [x.id, x.actor, x.door, x.verify, x.due])).toEqual([
      ['unmeasured:re_success_ratio:2026-12-09', 'RUN-DOCTOR', 'kpi.measure.connect', 're_success_ratio measured', '2026-12-10T10:00:00.000Z'],
      ['unmeasured:bottleneck_detect_to_prescription_min:2026-12-09', 'OP', 'kpi.measure.connect', 'bottleneck_detect_to_prescription_min measured', '2026-12-10T10:00:00.000Z'],
    ]);
  });
  test('once per day on the kpi-tree ledger · measured later → verified · never measured → succession after a day', () => {
    const file = rxPath(root(), 'kpi-tree', {}, P);
    const open = () => appendRxOnce(file, unmeasuredRx(nodes, () => null, T0, P));
    expect(open().length).toBe(3);
    expect(open().length).toBe(0);
    expect(sweepRxFile(file, at(60), reads({ lands_per_hour: 20 }), P).map(x => [x.row.kpi, x.to])).toEqual([['lands_per_hour', 'verified']]);
    expect(sweepRxFile(file, at(24 * 60 + 1), reads({}), P).map(x => [x.row.kpi, x.row.actor])).toEqual([['re_success_ratio', 'OP'], ['bottleneck_detect_to_prescription_min', 'DIRECTOR']]);
  });
});

describe('KPI receipts', () => {
  test('only declared kinds with nonempty proof count, never bulk re-green', () => {
    const rows = [
      { kind: 'PREGATE-GREEN', proof: 'receipt:1' },
      { kind: 'LAND-COMMIT', proof: 'commit:2' },
      { kind: 'PREGATE-GREEN', proof: null },
      { kind: 'PREGATE-GREEN', proof: '  ' },
      { kind: 'PREGATE-GREEN', proof: 'receipt:bulk', bulk: true },
      { kind: 'UNKNOWN', proof: 'receipt:3' },
    ];
    expect(countKpiReceipts(rows, ['PREGATE-GREEN', 'LAND-COMMIT'])).toBe(2);
    expect(countKpiReceipts(rows, ['RX-VERIFIED'])).toBe(0);
  });
});

describe('POLICY', () => {
  test('every family keeps the file its current readers read', () => {
    const r = '/s';
    expect([
      rxPath(r, 'organ', { organ: 'MK' }, P), rxPath(r, 'op', {}, P), rxPath(r, 'guardian', {}, P), rxPath(r, 'kpi-tree', {}, P),
      rxPath(r, 'nope', { elan: 'BRD' }, P), knobPath(r, 'TRAIN-MANAGER', P),
    ]).toEqual(['/s/elan/organs/mk/prescriptions.jsonl', '/s/cos/prescriptions.jsonl', '/s/elan/guardian/rx.jsonl', '/s/elan/kpi-tree/rx.jsonl', '/s/elan/brd/rx.jsonl', '/s/elan/train-manager/knobs.jsonl']);
    expect(() => rxPath(r, 'default', {}, P)).toThrow('{elan}');
    expect(readFileSync(join(import.meta.dir, '../../../graphs/policies/elan-ledger.yaml'), 'utf8')).toContain('kpi-tree: elan/kpi-tree/rx.jsonl');
  });
});
