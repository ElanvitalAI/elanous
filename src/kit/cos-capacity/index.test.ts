import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeKitNode } from '../../graph-runner/kit-node-kinds.js';
import { inboxSnapshot } from '../failure-inbox/snapshot.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { decideIntake, deriveOwner, inspectIntake, intakeLedgerRow, loadCosCapacity, type IntakeInput } from './index.js';
import { readIntake, recordIntake } from './live.js';
import { capacityGraphStep, runCapacitySupervisor } from './supervisor.js';

const failures = (root: string) => [...inboxSnapshot(root).rows.values()];
const start = Date.parse('2026-12-07T00:00:00+09:00');
const map = loadLiaisonMap()!;
const input: IntakeInput = {
  id: 'signal-1', sender: 'DSP', source: 'incident', at: start, kind: 'kpi-drop',
  incident_key: 'kpi-drop:idle', stage: 'idle_hands_with_ready_cells', body: 'Idle hands',
};

test('ownerless handling is timely but does not weaken a named owner closure deadline', () => {
  const base = intakeLedgerRow({ ...input, incident_key: 'readback:wake:TEST', kind: 'readback:wake:TEST' }, [], map, start);
  const ownerless = { ...base, decision: 'direct' as const, reason: 'ownerless', owner: 'ORG-SENSOR', actionRequired: true, due: start + 1000 };
  expect(inspectIntake([ownerless], [{ id: ownerless.id, handledAt: start + 1000 }], start + 1000)).toEqual([]);
  expect(inspectIntake([ownerless], [{ id: ownerless.id, handledAt: start + 1001 }], start + 1001).map(c => c.reason)).toEqual(['owner-sla']);
  expect(inspectIntake([ownerless], [], start + 1000).map(c => c.reason)).toEqual(['owner-sla']);
  expect(inspectIntake([ownerless], [{ id: ownerless.id, closedAt: start + 500 }], start + 1000).map(c => c.reason)).toEqual(['owner-sla']);
  expect(inspectIntake([{ ...ownerless, reason: 'mapped' }], [{ id: ownerless.id, handledAt: start + 1000 }], start + 1000)).toEqual([]);
  expect(inspectIntake([ownerless], [{ id: ownerless.id, handledAt: start - 1 }], start + 1000).map(c => c.reason)).toEqual(['owner-sla']);
  const named = { ...ownerless, reason: 'over-budget', owner: 'GUARDIAN' };
  expect(inspectIntake([named], [{ id: named.id, handledAt: start }], start + 1000).map(c => c.reason)).toEqual(['owner-sla']);
});

test('explicit OP intake and an incident owner fallback retain their own decisions', () => {
  const common = { ...input, stage: undefined, kind: 'unmapped', incident_key: 'unmapped' };
  const explicit = intakeLedgerRow({ ...common, owner: 'OP' }, [], map, start);
  const incident = intakeLedgerRow({ ...common, incidentOwner: 'OP' }, [], map, start);
  expect([explicit.owner, explicit.decision, explicit.due]).toEqual(['OP', 'direct', undefined]);
  expect([incident.owner, incident.decision, incident.due]).toEqual(['OP', 'op', undefined]);
});

test('ownerless repairs ask for a named handoff instead of promising ORG-SENSOR closure', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-ownerless-goal-'));
  try {
    const at = Date.parse('2026-12-23T00:00:00Z');
    const row = recordIntake(root, {
      id: 'readback-ownerless', at, source: 'incident', sender: 'DSP',
      kind: 'readback:wake:TEST', incident_key: 'readback:wake:TEST',
      body: 'readback incident requires an ownerless handoff', actionRequired: true,
    });
    expect(row).toMatchObject({ decision: 'direct', reason: 'ownerless', owner: 'ORG-SENSOR' });
    expect(row?.due).toBeDefined();
    expect(runCapacitySupervisor(root, 'card', row!.due! + 1).cards).toBe(1);
    const goal = [...inboxSnapshot(root).rows.values()].find(failure => failure.by === 'COS');
    expect(goal).toMatchObject({
      line: 'Ownerless «readback» intake was not handed off in time',
      done: 'The next «readback» has a named owner and deadline before the intake deadline.',
    });
    expect(goal?.line.includes('ORG-SENSOR')).toBe(false);
    expect(goal?.done?.includes('closed by ORG-SENSOR')).toBe(false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('verify inspects an overdue ownerless intake without creating a repair goal', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-verify-ownerless-'));
  try {
    const row = recordIntake(root, {
      id: 'verify-ownerless', at: start, source: 'incident', sender: 'DSP',
      kind: 'unmapped:verify', incident_key: 'unmapped:verify', body: 'verify ownerless intake', actionRequired: true,
    });
    expect(row?.owner).toBe('ORG-SENSOR');
    const result = capacityGraphStep(root, 'verify') as { missing: number; cards: number };
    expect(result).toMatchObject({ missing: 1, cards: 0 });
    expect(failures(root)).toEqual([]);
    expect(existsSync(join(root, 'cos', 'inspection.json'))).toBe(true);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('informational ownerless responses are timely without resolving a named incident', () => {
  const base = intakeLedgerRow({ ...input, incident_key: 'unmapped:info', kind: 'unmapped:info' }, [], map, start);
  const ownerless = { ...base, decision: 'direct' as const, reason: 'ownerless', owner: 'ORG-SENSOR', actionRequired: false, due: start + 1000 };
  expect(inspectIntake([ownerless], [{ id: ownerless.id, handledAt: start + 1001 }], start + 1001).map(c => c.reason)).toEqual(['sensor-response']);
  expect(inspectIntake([ownerless], [], start + 1000).map(c => c.reason)).toEqual(['sensor-response']);
  expect(inspectIntake([ownerless], [{ id: ownerless.id, respondedAt: start + 1000 }], start + 1000)).toEqual([]);
});

test('clamps policy outliers and preserves a disabled budget', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cos-policy-'));
  try {
    const file = join(dir, 'cos-capacity.yaml');
    const shipped = readFileSync(join(import.meta.dir, '../../../graphs/policies/cos-capacity.yaml'), 'utf8');
    writeFileSync(file, shipped.replace(/op_items_per_hour_max: .*$/m, 'op_items_per_hour_max: -3')
      .replace(/mail_trigger_turn_ratio_max: .*$/m, 'mail_trigger_turn_ratio_max: 9'));
    expect(loadCosCapacity(file).budget).toMatchObject({ op_items_per_hour_max: 0, mail_trigger_turn_ratio_max: 1 });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test('derives stage and event owners and sends ownerless rows to Org Sensor', () => {
  expect(deriveOwner(map, input)).toBe('DSP');
  expect(deriveOwner(map, { ...input, stage: undefined, incident_key: 'land-stall:rail' })).toBe('TRAIN-MANAGER');
  expect(decideIntake({ source: 'incident', sender: 'DSP', recipient: 'OP', kind: 'kpi-drop', at: start, key: {}, ref: {} }, [], loadCosCapacity())).toMatchObject({
    grade: 'kpi-drop', decision: 'direct', owner: 'ORG-SENSOR', reason: 'ownerless',
  });
});

test('an explicitly OP-owned readback stays with OP without a liaison event', () => {
  const row = intakeLedgerRow({ ...input, id: 'readback-op', kind: 'readback:bounce:HAND-05:msg:1', incident_key: 'readback:bounce:HAND-05:msg:1', owner: 'OP' }, [], map, start);
  expect(row).toMatchObject({ decision: 'direct', owner: 'OP' });
  expect(row.reason).not.toBe('ownerless');
  expect(row.due).toBeUndefined();
});

test('ORG-SENSOR SLA is first response, while other owners keep resolution SLA', () => {
  const row = intakeLedgerRow({ ...input, id: 'sensor-sla', stage: undefined, incident_key: 'unmapped:incident', actionRequired: true }, [], map, start);
  if (row.due === undefined) throw new Error('Missing ORG-SENSOR SLA');
  expect(inspectIntake([row], [{ id: row.id, deliveredAt: row.due - 1 }], row.due)).toEqual([]);
  expect(inspectIntake([row], [{ id: row.id, deliveredAt: row.due + 1 }], row.due)[0]?.body).toContain('first-response deadline');
});

test('persisted ownerless handling and OP readback retain their distinct deadlines', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-merge-'));
  try {
    const op = recordIntake(root, { ...input, id: 'op-readback', owner: 'OP', kind: 'readback:bounce:TEST', incident_key: 'readback:bounce:TEST' });
    const sensor = recordIntake(root, { ...input, id: 'ownerless', stage: undefined, kind: 'unmapped:incident', incident_key: 'unmapped:incident', actionRequired: true });
    expect(op).toMatchObject({ owner: 'OP', decision: 'direct' });
    expect(op?.due).toBeUndefined();
    expect(sensor).toMatchObject({ owner: 'ORG-SENSOR', reason: 'ownerless', decision: 'direct' });
    if (sensor?.due === undefined) throw new Error('Missing ORG-SENSOR deadline');
    expect(readIntake(root).map(row => row.id)).toEqual(['op-readback', 'ownerless']);
    expect(recordIntake(root, { ...input, id: 'ownerless' })).toEqual(sensor);
    expect(readIntake(root)).toHaveLength(2);
    expect(inspectIntake([sensor], [{ id: sensor.id, handledAt: sensor.due }], sensor.due)).toEqual([]);
    expect(inspectIntake([sensor], [{ id: sensor.id, deliveredAt: sensor.due }], sensor.due)).toEqual([]);
    expect(inspectIntake([sensor], [], sensor.due).map(card => card.reason)).toEqual(['owner-sla']);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('a live ownerless receipt does not mistake delivery for handling', () => {
  const row = intakeLedgerRow({ ...input, id: 'sensor-live', stage: undefined, incident_key: 'unmapped:incident', actionRequired: true }, [], map, start);
  if (row.due === undefined) throw new Error('Missing ORG-SENSOR deadline');
  expect(inspectIntake([row], [{ id: row.id, deliveredAt: row.due - 1, handledAt: undefined }], row.due).map(card => card.reason)).toEqual(['owner-sla']);
  expect(inspectIntake([row], [{ id: row.id, deliveredAt: row.due - 1, handledAt: row.due }], row.due)).toEqual([]);
});

test('grade matching and sender quota limit ordinary OP admissions while crown bypasses the quota', () => {
  const first = { ...input, incident_key: undefined, kind: 'first-class-decision-lane' };
  const rows: ReturnType<typeof intakeLedgerRow>[] = [];
  for (const event of [{ ...first, id: 'crown', kind: 'crown-directive' }, first, { ...first, id: 'overflow' }]) {
    rows.push(intakeLedgerRow(event, rows, map, start));
  }
  expect(rows.map(({ grade, decision }) => [grade, decision])).toEqual([
    ['crown', 'op'], ['first-class', 'op'], ['first-class', 'direct'],
  ]);
});

test('dedupes inside the configured window and reconsiders a fresh occurrence after it', () => {
  const initial = [intakeLedgerRow(input, [], map, start)];
  const retry = { ...input, id: 'signal-2' };
  expect(intakeLedgerRow(retry, initial, map, Date.parse('2026-12-07T01:59:00+09:00'))).toMatchObject({
    decision: 'fold', reason: 'duplicate', related: 'signal-1',
  });
  expect(intakeLedgerRow(retry, initial, map, Date.parse('2026-12-07T02:00:00+09:00')).decision).toBe('direct');
});

test('an action outside verify|card is refused in one line and writes nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-inspector-refuse-'));
  try {
    const before = existsSync(root) ? readdirSync(root) : [];
    for (const action of ['', 'missing-id', 'no response', 'permission denied']) {
      const refused = capacityGraphStep(root, action);
      expect(refused).toEqual({ refused: `refused: ${action || 'empty action'} is outside verify|card` });
      expect(String((refused as { refused: string }).refused).includes('\n')).toBe(false);
    }
    expect(existsSync(root) ? readdirSync(root) : []).toEqual(before);
    const door = await executeKitNode({ kitName: 'cos-capacity', action: 'permission denied', inputs: {}, root, artifactsDir: root });
    expect(door).toMatchObject({ ok: false, error: 'refused: permission denied is outside verify|card' });
    expect(existsSync(root) ? readdirSync(root) : []).toEqual(before);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
