import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeKitNode } from '../../graph-runner/kit-node-kinds.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { decideIntake, deriveOwner, intakeLedgerRow, loadCosCapacity, type IntakeInput } from './index.js';
import { capacityGraphStep } from './supervisor.js';

const start = Date.parse('2026-12-07T00:00:00+09:00');
const map = loadLiaisonMap()!;
const input: IntakeInput = {
  id: 'signal-1', sender: 'DSP', source: 'incident', at: start, kind: 'kpi-drop',
  incident_key: 'kpi-drop:idle', stage: 'idle_hands_with_ready_cells', body: 'Idle hands',
};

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
