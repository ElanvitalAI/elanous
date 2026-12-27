import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COUNCIL_ACTS_KEY, councilExecutes } from '../../../kit/council-acts/index.js';
import { liveSubRxTick } from '../../../kit/elan-organ/rx-levers-live.js';
import { appendRx, loadElanLedgerPolicy, readRx, rxPath, rxRow, sweepRx } from '../../../kit/elan-ledger/index.js';
import { owedRx } from '../../../kit/elan-organ/rx-actor.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { defaultMsgStorePath, openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RX-SUB-NO-DOOR-STRUCT-CARD',
  title: 'Doorless TC rows leave the sweep with one OP alert per family and cause',
  async run({ universeRoot: stateRoot }) {
    const ledger = loadElanLedgerPolicy();
    // Each row gets its own live tick and fresh mail/ledger; no outcome is seeded.
    const measureDoorless = (label: string, part: string, cause: string) => {
      const root = join(stateRoot, label);
      const file = rxPath(root, 'organ', { organ: 'tc' }, ledger);
      const now = new Date('2026-12-20T00:00:00Z');
      const id = `tc:${part}@${now.toISOString()}`;
      appendRx(file, [rxRow({ id, actor: 'DSP', elan: 'TC', kpi: 'throughput', symptom: part, door: 'repair',
        due: '2026-12-21T00:00:00Z', verify: 'throughput >= 1', succession: ['COS', 'OP'] }, now, ledger)]);
      const tick = liveSubRxTick(root, 'DSP', now);
      const row = readRx(file).find(r => r.id === id);
      const store = openMsgStore(defaultMsgStorePath(root));
      let alerts;
      try { alerts = store.listByRecipient('OP', 0, 20); } finally { store.close(); }
      const open = owedRx(root, 'DSP', ['tc']).rows.some(r => r.id === id);
      const swept = sweepRx(readRx(file), new Date('2026-12-21T00:00:00Z'), () => 0, ledger).some(r => r.id === id);
      const expectedReason = `no lever for ${cause} in rx-levers.yaml`;
      const observed = { tick, status: row?.status, actor: row?.actor, step: row?.step, reason: row?.no_act_door, open, swept,
        alerts: alerts.map(a => ({ intent: a.intent, refs: a.refs, body: a.body })) };
      if (tick.why !== null || !tick.result?.carded?.includes(id) || tick.result.handedUp.some(r => r.rx === id)
        || tick.result.held.some(r => r.rx === id) || row?.status !== 'carded' || row.actor !== 'DSP' || row.step !== 0
        || row.no_act_door !== expectedReason || open || swept || alerts.length !== 1 || alerts[0]?.intent !== 'alert'
        || !alerts[0]?.refs?.includes(`rx:${id}`) || !alerts[0]?.refs?.includes(`cause:${cause}`)
        || alerts[0]?.body !== `no-act-door: ${part.split(':')[0]}:${cause} — ${expectedReason}`) {
        return { ok: false as const, diff: `${label}: expected a live-tick carded ${part} row, no open or handed-up row, and one OP alert; observed ${JSON.stringify(observed)}` };
      }
      return null;
    };
    // C1: the named capacity cause and a doorless stage-jam are independent cases.
    const c1Hands = measureDoorless('C1 hands', 'stage-capacity:hands', 'hands');
    if (c1Hands) return c1Hands;
    const c1Jam = measureDoorless('C1 stage-jam', 'stage-jam:hands:unmapped-jam', 'unmapped-jam');
    if (c1Jam) return c1Jam;
    // E1: repeat the same family and cause in new rows across real ticks, not a substituted hook.
    {
      const root = join(stateRoot, 'E1 live repeat');
      const file = rxPath(root, 'organ', { organ: 'tc' }, ledger);
      const start = Date.parse('2026-12-20T00:00:00Z');
      const ids: string[] = [];
      const ticks = [];
      for (let i = 0; i < 3; i++) {
        const now = new Date(start + i * 60_000);
        const id = `tc:stage-capacity:hands@${now.toISOString()}`;
        ids.push(id);
        appendRx(file, [rxRow({ id, actor: 'DSP', elan: 'TC', kpi: 'throughput', symptom: 'stage-capacity:hands', door: 'repair',
          due: '2026-12-21T00:00:00Z', verify: 'throughput >= 1', succession: ['COS', 'OP'] }, now, ledger)]);
        ticks.push(liveSubRxTick(root, 'DSP', now));
      }
      const rows = readRx(file);
      const store = openMsgStore(defaultMsgStorePath(root));
      let alerts;
      try { alerts = store.listByRecipient('OP', 0, 20); } finally { store.close(); }
      const open = owedRx(root, 'DSP', ['tc']).rows;
      if (ticks.some((tick, i) => tick.why !== null || !tick.result?.carded?.includes(ids[i]!))
        || ids.some(id => !rows.some(r => r.id === id && r.status === 'carded' && r.no_act_door === 'no lever for hands in rx-levers.yaml'))
        || open.length !== 0 || alerts.length !== 1 || alerts[0]?.intent !== 'alert'
        || !alerts[0]?.refs?.includes(`rx:${ids[0]}`) || !alerts[0]?.refs?.includes('cause:hands')) {
        return { ok: false as const, diff: `E1 repeated hands expected 3 carded rows, 0 open rows and 1 OP alert from live ticks; observed ${rows.filter(r => r.status === 'carded').length} carded, ${open.length} open and ${alerts.length} OP alerts.\n${JSON.stringify({ ticks, rows, open, alerts })}` };
      }
    }
    // U1: inject the named cause again through the exported live entry point in its own universe.
    const u1Hands = measureDoorless('U1 hands', 'stage-capacity:hands', 'hands');
    if (u1Hands) return u1Hands;
    // PROMISE-KEPT-RX-SUB-NO-DOOR-STRUCT-CARD: doorless stage-capacity rows are still carded when council execution is disabled.
    {
      const root = join(stateRoot, 'C1 council-disabled');
      await setOpsValue({ key: COUNCIL_ACTS_KEY, value: false, by: 'OP', why: 'CEO 12-23' }, { stateRoot: root });
      if (councilExecutes(root)) return { ok: false as const, diff: 'C1 council-disabled: expected councilExecutes to be false' };
      const file = rxPath(root, 'organ', { organ: 'tc' }, ledger);
      const now = new Date('2026-12-20T00:00:00Z');
      const id = `tc:stage-capacity:hands@${now.toISOString()}`;
      appendRx(file, [rxRow({ id, actor: 'DSP', elan: 'TC', kpi: 'throughput', symptom: 'stage-capacity:hands', door: 'repair',
        due: '2026-12-21T00:00:00Z', verify: 'throughput >= 1', succession: ['COS', 'OP'] }, now, ledger)]);
      const tick = liveSubRxTick(root, 'DSP', now);
      const row = readRx(file).find(r => r.id === id);
      const store = openMsgStore(defaultMsgStorePath(root));
      let alerts;
      try { alerts = store.listByRecipient('OP', 0, 20); } finally { store.close(); }
      const open = owedRx(root, 'DSP', ['tc']).rows.some(r => r.id === id);
      const swept = sweepRx(readRx(file), new Date('2026-12-21T00:00:00Z'), () => 0, ledger).some(r => r.id === id);
      const expectedReason = 'no lever for hands in rx-levers.yaml';
      if (tick.why !== null || !tick.result?.carded?.includes(id) || row?.status !== 'carded'
        || row.no_act_door !== expectedReason || open || swept || alerts.length !== 1 || alerts[0]?.intent !== 'alert'
        || !alerts[0]?.refs?.includes(`rx:${id}`) || !alerts[0]?.refs?.includes('cause:hands')) {
        return { ok: false as const, diff: `C1 council-disabled: expected carded stage-capacity:hands with 1 OP alert and 0 open/swept rows; observed ${JSON.stringify({ tick, row, open, swept, alerts })}` };
      }
    }
    const file = rxPath(stateRoot, 'organ', { organ: 'tc' }, ledger);
    const now = new Date('2026-12-20T00:00:00Z');
    const later = new Date('2026-12-21T00:00:00Z');
    const seed = (part: string, actor: string) => {
      const id = `tc:${part}@${now.toISOString()}`;
      appendRx(file, [rxRow({ id, actor, elan: 'TC', kpi: 'throughput', symptom: part, door: 'repair',
        due: later.toISOString(), verify: 'throughput >= 1', succession: ['COS', 'OP'] }, now, ledger)]);
      return id;
    };
    const cards = () => {
      const store = openMsgStore(defaultMsgStorePath(stateRoot));
      try { return store.listByRecipient('OP', 0, 20); } finally { store.close(); }
    };
    const tick = (actor: string, ok = true, missing = false) => {
      now.setUTCMinutes(now.getUTCMinutes() + 1);
      return subRxTick({ stateRoot, actor, now, ledger, organIds: ['tc'],
        ...(missing ? { authority: () => null } : {}),
        levers: { 'land-repair-lane': () => { pulls++; return { ok, why: ok ? 'lane woken' : 'lane unavailable' }; } } });
    };
    let pulls = 0;
    const fail = (reason: string) => ({ ok: false as const, reason, diff: JSON.stringify({ rows: readRx(file), cards: cards(), pulls }) });
    const first = seed('stage-capacity:stage:unmappedtest', 'DSP');
    tick('DSP');
    const row = readRx(file)[0];
    const [card] = cards();
    if (row?.status !== 'carded' || !row.no_act_door || cards().length !== 1 || card?.intent !== 'alert'
      || !card.refs?.includes(`rx:${first}`) || !card.refs.includes('cause:stage-unmappedtest')
      || card.body !== `no-act-door: stage-capacity:stage-unmappedtest — ${row.no_act_door}`) return fail('first structural card');
    for (let i = 0; i < 3; i++) tick('DSP');
    seed('stage-capacity:stage:unmappedtest', 'DSP');
    tick('DSP');
    const rows = readRx(file);
    if (rows.length !== 2 || rows.some(r => r.status !== 'carded' || !r.no_act_door) || cards().length !== 1
      || owedRx(stateRoot, 'DSP', ['tc']).rows.length || sweepRx(rows, later, () => 0, ledger).length) return fail(`repeated ticks expected 2 carded rows, 0 open rows and 1 OP card; observed rows=${JSON.stringify(rows.map(r => ({ status: r.status, reason: r.no_act_door })))} open=${owedRx(stateRoot, 'DSP', ['tc']).rows.length} sweep=${sweepRx(rows, later, () => 0, ledger).length} cards=${cards().length}`);
    const train = 'TRAIN-MANAGER';
    const land = () => seed('stage-jam:land:land-queue-jam', train);
    const success = land();
    const landResult = tick(train);
    if (landResult.pulled[0]?.rx !== success || pulls !== 1 || readRx(file).find(r => r.id === success)?.status !== 'done') return fail(`actionable land expected one pull for ${success} and status done; observed result=${JSON.stringify(landResult)} pulls=${pulls} status=${readRx(file).find(r => r.id === success)?.status}`);
    const failed = land();
    if (tick(train, false).handedUp[0]?.to !== 'COS' || readRx(file).find(r => r.id === failed)?.status !== 'handoff'
      || cards().length !== 1) return fail('failed pull must climb');
    const unowned = land();
    const none = seed('subcoord:off-phase:TRAIN-MANAGER', train);
    tick(train, true, true);
    const reason = (id: string) => readRx(file).find(r => r.id === id)?.no_act_door;
    if (!reason(unowned)?.includes('authority') || !reason(none)?.includes('code defect') || cards().length !== 3) return fail('unowned and declared none');
    const rocket = 'RELEASE-ROCKET';
    const stalled = seed('subcoord:stalled:RELEASE-ROCKET', rocket);
    liveSubRxTick(stateRoot, rocket, now);
    const cardedOnce = (id: string, cause: string) => {
      const row = readRx(file).find(r => r.id === id);
      const alerts = cards().filter(m => m.refs?.includes(`cause:${cause}`));
      return row?.status === 'carded' && row.no_act_door && alerts.length === 1 && alerts[0]?.refs?.includes(`rx:${id}`);
    };
    if (!cardedOnce(stalled, 'subcoord-stalled')) return fail('actor outside lever table');

    const direct = seed('stage-capacity:unmappedtest', 'DSP');
    const actionable = land();
    const spent = readRx(file).filter(r => r.id === direct || r.id === actionable)
      .map(r => ({ ...r, status: 'escalated' as const, step: r.succession.length, why: 'succession spent' }));
    appendRx(file, spent);
    liveSubRxTick(stateRoot, 'DSP', now);
    if (!cardedOnce(direct, 'unmappedtest')) return fail('escalated hands backfill');
    const pullsBeforeRetry = pulls;
    const after = readFileSync(file, 'utf8');
    liveSubRxTick(stateRoot, 'DSP', now);
    liveSubRxTick(stateRoot, rocket, now);
    tick(train);
    if (readFileSync(file, 'utf8') !== after || pulls !== pullsBeforeRetry || cards().length !== 5
      || !cardedOnce(direct, 'unmappedtest') || !cardedOnce(stalled, 'subcoord-stalled')) return fail('repeat tick or replayed escalation');
    seed('stage-capacity:unmappedtest', 'DSP');
    tick('DSP');
    if (!cardedOnce(direct, 'unmappedtest') || readRx(file).some(r => r.id.startsWith('tc:stage-capacity:unmappedtest@') && r.status !== 'carded')) return fail('direct capacity cause');
    return { ok: true };
  },
}];
