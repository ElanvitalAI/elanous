// OP-ELAN-INSPECTOR — the institutional supervisor (runaway ⊕ omission) on the real COS intake door
// and the real bottleneck-doctor brain ladder. E1 is the coordinator edge (narrow at 3, stop at 5 with
// one OP card, an omission cards immediately). E2 is two brain-high refusals falling through to the
// next grade while the deterministic first stage keeps running. Out-of-contract input is one refusal
// line and zero state change.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { chooseWithin, type Candidate } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { capacityGraphStep } from '../../../kit/cos-capacity/supervisor.js';
import { intakeLedgerRow, inspectIntake, loadCosCapacity, type IntakeInput, type IntakeRow } from '../../../kit/cos-capacity/index.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import type { SimWorldScenario } from '../types.js';

const AT = Date.parse('2026-12-07T13:36:00+09:00');
const REPEAT = 5;
const NARROW_AT = 3;
const STOP_AT = 5;

function repeat(n: number): IntakeInput {
  return {
    id: `rx-${n}`, at: AT + n, source: 'detection', sender: 'PULSE', kind: 'idle-with-work',
    stage: 'idle_hands_with_ready_cells', prescription: 'repeated', body: `Repeat prescription ${n}`,
  };
}

function decide(inputs: readonly IntakeInput[]): IntakeRow[] {
  const map = loadLiaisonMap();
  if (!map) throw new Error('Liaison map unavailable');
  const policy = loadCosCapacity();
  const rows: IntakeRow[] = [];
  for (const input of inputs) rows.push(intakeLedgerRow(input, rows, map, AT + rows.length, policy));
  return rows;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-ELAN-INSPECTOR',
  title: 'OP inspector narrows a repeat at 3, stops it at 5 with one OP card, cards an omission immediately, and falls back after two brain-high refusals',
  async run(ctx) {
    const root = ctx.universeRoot;
    const rows = decide(Array.from({ length: REPEAT }, (_, index) => repeat(index + 1)));
    const cards = inspectIntake(rows, [], AT + REPEAT);
    const direct: IntakeInput = {
      id: 'omission-1', at: AT, source: 'incident', sender: 'PULSE', kind: 'kpi-drop',
      incident_key: 'kpi-drop:idle', stage: 'idle_hands_with_ready_cells', body: 'Owner SLA missed',
    };
    const directRow = decide([direct])[0]!;
    const beforeDue = inspectIntake([directRow], [], (directRow.due ?? AT) - 1);
    const missed = inspectIntake([directRow], [], directRow.due ?? AT);
    const closed = inspectIntake([directRow], [{ id: directRow.id, closedAt: (directRow.due ?? AT) - 1 }], directRow.due ?? AT);
    const store = new MsgStore(join(root, 'messages.db'));
    let posted = 0;
    try {
      for (const card of [...cards, ...missed]) {
        store.post({ from: 'COS', to: 'OP', body: card.body, refs: [`cos-card:${card.reason}:${card.id}`] });
        posted++;
      }
    } finally { store.close(); }
    const opCards = new MsgStore(join(root, 'messages.db'));
    let opCount = 0;
    try { opCount = opCards.list('OP').length; } finally { opCards.close(); }

    const { policy } = loadDoctor();
    const options: Candidate[] = [
      { stage: 'judge', metric: 'greens_per_hour', bound: 10, below: true, owner: 'JUDGE-BUTLER', action: 'keep the first stage', cause_key: 'greens_per_hour', score: 0 },
      { stage: 'judge', metric: 'judge_queue_median_wait', bound: 15, below: false, owner: 'JUDGE-BUTLER', action: 'read the queue', cause_key: 'judge_queue_median_wait', score: 0 },
    ] as Candidate[];
    const asked: string[] = [];
    const chosen = await chooseWithin(options, policy, async (grade) => {
      asked.push(grade);
      if (grade === 'brain-high') return null;
      return 'judge_queue_median_wait';
    });

    const edgeRoot = join(root, 'edges');
    mkdirSync(edgeRoot, { recursive: true });
    const snapshot = () => (existsSync(edgeRoot) ? readdirSync(edgeRoot).sort() : []);
    const before = snapshot();
    const refusals = ['', 'missing-id', 'no response', 'permission denied'].map(action => capacityGraphStep(edgeRoot, action));
    const after = snapshot();
    ctx.recorder.event('op.inspector', {
      narrow: rows[NARROW_AT - 1]?.intervention ?? null,
      stop: rows[STOP_AT - 1]?.decision ?? null,
      cards: cards.map(card => card.reason),
      omission: missed.map(card => card.reason),
      asked,
      brain: chosen.brain,
      refusals: refusals.map(row => 'refused' in row ? row.refused : 'accepted'),
    });

    const oneLine = (line: string) => line.length > 0 && !line.includes('\n');
    const checks: { ok: boolean; reason: string }[] = [
      { ok: rows[NARROW_AT - 1]?.intervention === 'narrow' && rows[NARROW_AT - 1]?.decision !== 'reject', reason: 'the third repeat did not narrow scope' },
      { ok: rows[STOP_AT - 1]?.intervention === 'stop' && rows[STOP_AT - 1]?.decision === 'reject' && rows[STOP_AT - 1]?.reason === 'inspector-stop', reason: 'the fifth repeat did not stop' },
      { ok: cards.length === 1 && cards[0]?.reason === 'runaway' && cards[0]?.id === 'rx-5', reason: 'the stop did not raise exactly one runaway card' },
      { ok: directRow.decision === 'direct' && beforeDue.length === 0 && missed.length === 1 && missed[0]?.reason === 'owner-sla' && closed.length === 0, reason: 'an owner omission was not an immediate card' },
      { ok: opCount === 2 && posted === 2, reason: 'OP did not receive one runaway card and one omission card' },
      { ok: JSON.stringify(asked) === JSON.stringify(['brain-high', 'brain-high', 'brain-base']) && chosen.brain === 'ok' && chosen.candidate?.cause_key === 'judge_queue_median_wait' && chosen.asks === 3, reason: 'two brain-high refusals did not fall through to the next grade' },
      { ok: refusals.every(row => 'refused' in row && oneLine(row.refused) && row.refused.startsWith('refused: ')) && JSON.stringify(after) === JSON.stringify(before), reason: 'out-of-contract input was not refused in one line with zero state change' },
    ];
    const failed = checks.find(check => !check.ok);
    return failed ? { ok: false, diff: failed.reason, reason: failed.reason } : { ok: true };
  },
}];
