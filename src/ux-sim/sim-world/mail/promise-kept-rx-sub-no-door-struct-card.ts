// PROMISE-KEPT-RX-SUB-NO-DOOR-STRUCT-CARD — Doorless TC Rx rows are marked no_act_door and carded once even when council execution is disabled
import { join } from 'node:path';
import { COUNCIL_ACTS_KEY, councilExecutes } from '../../../kit/council-acts/index.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow, sweepRx } from '../../../kit/elan-ledger/index.js';
import { owedRx } from '../../../kit/elan-organ/rx-actor.js';
import { liveSubRxTick } from '../../../kit/elan-organ/rx-levers-live.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-RX-SUB-NO-DOOR-STRUCT-CARD',
    title: 'Doorless TC Rx rows are marked no_act_door and carded once even when council execution is disabled',
    async run({ universeRoot: stateRoot, recorder }) {
      const ledger = loadElanLedgerPolicy();
      const due = '2026-12-21T00:00:00Z';
      const listAlerts = (root: string) => {
        const store = openMsgStore(defaultMsgStorePath(root));
        try { return store.listByRecipient('OP', 0, 50); } finally { store.close(); }
      };
      const disableCouncil = async (root: string) => {
        await setOpsValue({ key: COUNCIL_ACTS_KEY, value: false, by: 'OP', why: 'CEO 12-23' }, { stateRoot: root });
        if (councilExecutes(root)) return 'councilExecutes remained true after setting council-acts.yaml#execute=false';
        return null;
      };

      // C1: doorless rows across stage-capacity, stage-jam, and subcoord families when council execution is disabled.
      const cases = [
        { label: 'C1-stage-capacity-hands', actor: 'DSP', part: 'stage-capacity:hands', family: 'stage-capacity', cause: 'hands', reason: 'no lever for hands in rx-levers.yaml' },
        { label: 'C1-stage-jam-unmapped', actor: 'DSP', part: 'stage-jam:hands:unmapped-jam', family: 'stage-jam', cause: 'unmapped-jam', reason: 'no lever for unmapped-jam in rx-levers.yaml' },
        { label: 'C1-subcoord-off-phase', actor: 'TRAIN-MANAGER', part: 'subcoord:off-phase:TRAIN-MANAGER', family: 'subcoord', cause: 'subcoord-off-phase',
          reason: 'no lever by design for subcoord-off-phase: code defect — the TC-SUBTARGET-PHASE cell carries the fix (the sub reads the phase ledger)' },
      ] as const;

      let checksPassed = 0;
      for (const c of cases) {
        const root = join(stateRoot, c.label);
        const disabledErr = await disableCouncil(root);
        if (disabledErr) return simWorldFailure(disabledErr, c.label);
        const file = rxPath(root, 'organ', { organ: 'tc' }, ledger);
        const now = new Date('2026-12-20T00:00:00Z');
        const id = `tc:${c.part}@${now.toISOString()}`;
        appendRx(file, [rxRow({ id, actor: c.actor, elan: 'TC', kpi: 'throughput', symptom: c.part, door: 'repair',
          due, verify: 'throughput >= 1', succession: ['COS', 'OP'] }, now, ledger)]);
        const tick = liveSubRxTick(root, c.actor, now);
        const row = readRx(file).find(r => r.id === id);
        const alerts = listAlerts(root);
        const open = owedRx(root, c.actor, ['tc']).rows.some(r => r.id === id);
        const swept = sweepRx(readRx(file), new Date(due), () => 0, ledger).some(r => r.id === id);
        recorder.event('no-door.case', { label: c.label, status: row?.status, reason: row?.no_act_door, alerts: alerts.length, open, swept });
        if (tick.why !== null || !tick.result?.carded?.includes(id) || tick.result.handedUp.some(h => h.rx === id)
          || tick.result.held.some(h => h.rx === id) || row?.status !== 'carded' || row.actor !== c.actor || row.step !== 0
          || row.no_act_door !== c.reason || open || swept || alerts.length !== 1 || alerts[0]?.intent !== 'alert'
          || !alerts[0]?.refs?.includes(`rx:${id}`) || !alerts[0]?.refs?.includes(`cause:${c.cause}`)
          || alerts[0]?.body !== `no-act-door: ${c.family}:${c.cause} — ${c.reason}`) {
          return simWorldFailure(`${c.label}: expected carded row with no_act_door and 1 OP alert`,
            JSON.stringify({ tick, row, open, swept, alerts }));
        }
        checksPassed++;
      }

      // E1-repeat: repeated ticks for (stage-capacity, hands) with council execution disabled produce 1 OP alert total.
      {
        const root = join(stateRoot, 'E1-repeat');
        const disabledErr = await disableCouncil(root);
        if (disabledErr) return simWorldFailure(disabledErr, 'E1-repeat');
        const file = rxPath(root, 'organ', { organ: 'tc' }, ledger);
        const start = Date.parse('2026-12-20T00:00:00Z');
        const ids: string[] = [];
        for (let i = 0; i < 3; i++) {
          const now = new Date(start + i * 60_000);
          const id = `tc:stage-capacity:hands@${now.toISOString()}`;
          ids.push(id);
          appendRx(file, [rxRow({ id, actor: 'DSP', elan: 'TC', kpi: 'throughput', symptom: 'stage-capacity:hands', door: 'repair',
            due, verify: 'throughput >= 1', succession: ['COS', 'OP'] }, now, ledger)]);
          const tick = liveSubRxTick(root, 'DSP', now);
          if (tick.why !== null || !tick.result?.carded?.includes(id)) {
            return simWorldFailure(`E1-repeat tick ${i}: expected carded ${id}`, JSON.stringify(tick));
          }
        }
        const rows = readRx(file);
        const alerts = listAlerts(root);
        const open = owedRx(root, 'DSP', ['tc']).rows;
        const swept = sweepRx(rows, new Date(due), () => 0, ledger);
        if (rows.length !== 3 || rows.some(r => r.status !== 'carded' || r.no_act_door !== 'no lever for hands in rx-levers.yaml')
          || open.length !== 0 || swept.length !== 0 || alerts.length !== 1 || !alerts[0]?.refs?.includes(`rx:${ids[0]}`)) {
          return simWorldFailure('E1-repeat: expected 3 carded rows, 0 open, 0 swept, and 1 OP alert',
            JSON.stringify({ rows, open, swept, alerts }));
        }
        checksPassed++;
      }

      // E1-guard: actionable council row stays untouched when council execution is disabled, while actionable stage-jam runs its lever path.
      {
        const root = join(stateRoot, 'E1-guard');
        const disabledErr = await disableCouncil(root);
        if (disabledErr) return simWorldFailure(disabledErr, 'E1-guard');
        const file = rxPath(root, 'organ', { organ: 'tc' }, ledger);
        const now = new Date('2026-12-20T00:00:00Z');
        const councilId = `tc:stage-capacity:stage:pregate@${now.toISOString()}`;
        const jamId = `tc:stage-jam:land:land-queue-jam@${now.toISOString()}`;
        appendRx(file, [
          rxRow({ id: councilId, actor: 'GATE-DESK', elan: 'TC', kpi: 'pregate_throughput', symptom: 'stage-capacity:stage:pregate',
            door: 'gate-room-request', due, verify: 'pregate_throughput >= 50', succession: ['COS', 'OP'] }, now, ledger),
          rxRow({ id: jamId, actor: 'TRAIN-MANAGER', elan: 'TC', kpi: 'train_throughput', symptom: 'stage-jam:land:land-queue-jam',
            door: 'land-repair-lane', due, verify: 'train_throughput >= 1', succession: ['COS', 'OP'] }, now, ledger),
        ]);
        const gateTick = liveSubRxTick(root, 'GATE-DESK', now);
        const trainTick = liveSubRxTick(root, 'TRAIN-MANAGER', now);
        const rows = readRx(file);
        const gateRow = rows.find(r => r.id === councilId);
        const jamRow = rows.find(r => r.id === jamId);
        const alerts = listAlerts(root);
        if (councilExecutes(root) || gateTick.why !== null || (gateTick.result?.pulled.length ?? 0) !== 0
          || (gateTick.result?.carded?.length ?? 0) !== 0 || (gateTick.result?.handedUp.length ?? 0) !== 0
          || gateRow?.status !== 'open' || gateRow.no_act_door !== undefined || alerts.length !== 0
          || trainTick.why !== null || jamRow?.status === 'carded' || jamRow?.no_act_door !== undefined
          || (trainTick.result?.carded?.length ?? 0) !== 0) {
          return simWorldFailure('E1-guard: council guard weakened or actionable stage-jam carded',
            JSON.stringify({ gateTick, trainTick, gateRow, jamRow, alerts }));
        }
        checksPassed++;
      }

      recorder.event('simkit.metric', { tasks: 5, completed: checksPassed, hints: 0, calls: 5, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
