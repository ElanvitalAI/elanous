import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { readIntake, recordIntake } from '../../../kit/cos-capacity/live.js';
import { intakeLedgerRow, loadCosCapacity, inspectIntake, intakeKpis, type IntakeInput } from '../../../kit/cos-capacity/index.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import type { SimWorldScenario } from '../types.js';

export function runFloodNight(universeRoot?: string) {
  const map = loadLiaisonMap();
  if (!map) throw new Error('Liaison map unavailable');
  const policy = loadCosCapacity();
  const decideWindow = (inputs: readonly IntakeInput[], now: number) => {
    const history: ReturnType<typeof intakeLedgerRow>[] = [];
    for (const input of inputs) history.push(intakeLedgerRow(input, history, map, now, policy));
    return history;
  };
  const start = Date.parse('2026-12-07T00:00:00+09:00');
  const mailGroups = [
    ['TRAIN-MANAGER', 'lands_per_hour', 5],
    ['DSP', 'idle_hands_with_ready_cells', 4],
    ['RUN-DOCTOR', 'stalled_hands_over_10m', 4],
    ['REVIEW-LOOP', 'review_waiting', 3],
    ['HAND-09', 'idle_hands_with_ready_cells', 3],
    ['TC', 'review_waiting', 2],
    ['GUARDIAN', 'host_load_per_cpu', 1],
  ] as const;
  const inputs: IntakeInput[] = [];
  const add = (sender: string, stage: string | undefined, source: IntakeInput['source'], kind = 'info', extra: Partial<IntakeInput> = {}) => {
    const id = String(inputs.length + 1);
    inputs.push({ id, at: start + inputs.length * 60_000, sender, stage, source, kind, body: `Signal ${id}`, ...extra });
  };
  for (const [sender, stage, count] of mailGroups) {
    for (let n = 0; n < count; n++) add(sender, stage, 'mail');
  }
  add('CEO', undefined, 'mail', 'crown-directive');
  add('GATE-DESK', undefined, 'mail', 'first-class-decision-lane');
  for (let n = 0; n < 4; n++) add('PULSE', 'lands_per_hour', 'incident', 'kpi-drop');
  for (let n = 0; n < 4; n++) add('BRD', 'host_load_per_cpu', 'bus');
  for (let n = 0; n < 2; n++) add('OP', 'idle_hands_with_ready_cells', 'self-wake');
  add('ORG-SENSOR', 'review_waiting', 'detection', 'op.pattern', { summary: true });
  const rows: ReturnType<typeof intakeLedgerRow>[] = [];
  let delivery: { op: number; owner: number; ledger: number; incidents: number } | undefined;
  if (universeRoot) {
    const store = new MsgStore(join(universeRoot, 'messages.db'));
    const { policy } = loadIncidentPolicy();
    if (!policy) throw new Error('Incident policy unavailable');
    const io = { stateRoot: universeRoot, policy };
    try {
      for (const input of inputs) {
        const row = recordIntake(universeRoot, input);
        if (!row) throw new Error(`Intake failed for ${input.id}`);
        rows.push(row);
        if (input.source === 'incident') {
          raise(io, { key: `cos-sim:${input.id}`, owner: row.owner ?? 'COS', by: input.sender,
            severity: 'P1', detail: input.body }, new Date(input.at));
        }
        if (row.owner && (row.decision === 'op' || row.decision === 'direct') && row.source !== 'self-wake') {
          store.post({ from: row.sender, to: row.owner, body: row.body, refs: ['forwarded-from:OP'] });
        }
      }
      delivery = {
        op: store.list('OP').length,
        owner: store.list('DSP').filter(mail => mail.refs?.includes('forwarded-from:OP')).length,
        ledger: readIntake(universeRoot).length,
        incidents: readIncidents(io).filter(row => row.key.startsWith('cos-sim:')).length,
      };
    } finally {
      store.close();
    }
  } else {
    for (const input of inputs) rows.push(intakeLedgerRow(input, rows, map, input.at, policy));
  }
  const crown = rows.find(row => row.grade === 'crown');
  const kpis = intakeKpis(rows);
  const idleAt = Date.parse('2026-12-07T13:36:00+09:00');
  const idle: IntakeInput = {
    id: 'idle-HAND-04-HAND-15', at: idleAt, source: 'detection', sender: 'PULSE',
    kind: 'idle-with-work', stage: 'idle_hands_with_ready_cells', body: 'HAND-04 and HAND-15 idle with work for four hours',
  };
  const idleRows = decideWindow([idle], idleAt);
  const idleDue = idleRows[0]?.due ?? idleAt;
  const repeated = decideWindow(Array.from({ length: 5 }, (_, n) => ({
    ...idle, id: `repeat-${n + 1}`, prescription: 'repeated', at: idleAt + n,
  })), idleAt + 5);
  const priorityRows = decideWindow([
    { ...idle, id: 'p1-admitted', kind: 'first-class-decision-lane' },
    { ...idle, id: 'p1-overflow', kind: 'first-class-decision-lane' },
  ], idleAt);
  const priorityDue = priorityRows[1]?.due ?? idleAt;
  return {
    rows, kpis, crown, idleRows, repeated, priorityRows, delivery,
    beforeIdleSla: inspectIntake(idleRows, [], idleDue - 1),
    afterIdleSla: inspectIntake(idleRows, [], idleDue),
    closedIdle: inspectIntake(idleRows, [{ id: idle.id, closedAt: idleDue - 1 }], idleDue),
    priorityCards: inspectIntake(priorityRows, [], priorityDue),
    runawayCards: inspectIntake(repeated, [], idleAt + 5),
  };
}

export function floodFailures(scene: ReturnType<typeof runFloodNight>): string[] {
  const { rows, kpis, crown, idleRows, repeated, priorityRows } = scene;
  const checks = {
    accounting: rows.length === 35 && new Set(rows.map(row => row.id)).size === 35
      && rows.every(row => row['forwarded-from'] === 'OP') && kpis.dropped === 0,
    capacity: kpis.op_items_per_hour <= 8 && kpis.op_wakes_per_hour <= 6 && kpis.direct_to_owner_ratio >= 0.70,
    crown: crown?.decision === 'op' && crown.at === crown.decidedAt && crown.wake,
    draft: kpis.rejected_no_draft === 1 && rows.every(row => row.decision !== 'op' || !row.summary || row.draft),
    runaway: repeated[2]?.intervention === 'narrow' && repeated[4]?.intervention === 'stop'
      && scene.runawayCards.length === 1 && scene.runawayCards[0]?.reason === 'runaway',
    firstClassSla: priorityRows[0]?.decision === 'op' && priorityRows[1]?.decision === 'direct'
      && scene.priorityCards.length === 1 && scene.priorityCards[0]?.reason === 'owner-sla',
    idleSla: idleRows[0]?.owner === 'DSP' && idleRows[0]?.decision === 'direct'
      && scene.beforeIdleSla.length === 0 && scene.afterIdleSla.length === 1 && scene.closedIdle.length === 0,
  };
  return Object.entries(checks).filter(([, passed]) => !passed).map(([check]) => check);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'cos-flood-night-1207',
  title: 'COS budgets a flood of OP signals and detects repeat and SLA failures',
  async run(ctx) {
    const scene = runFloodNight(ctx.universeRoot);
    ctx.recorder.event('cos.intake', scene);
    const failures = floodFailures(scene);
    const delivered = scene.delivery;
    // 출처: OP-ELAN-COS-CAPACITY-FILTER S0 completion threshold and fixture count.
    if (!delivered || delivered.op < 1 || delivered.op > 8 || delivered.owner < 1 ||
      delivered.ledger !== 35 || delivered.incidents !== 4) failures.push('actual delivery');
    return failures.length ? { ok: false, diff: failures.join(', ') } : { ok: true };
  },
}];
