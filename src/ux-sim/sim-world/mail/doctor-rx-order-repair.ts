import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { doctorHome, type Episode } from '../../../kit/bottleneck-doctor/cycle.js';
import { MINUTE, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { runDoctorNode } from '../../../kit/bottleneck-doctor/node.js';
import { rxOrder } from '../../../kit/bottleneck-doctor/rx-order.js';
import { loadRxLeverPolicy } from '../../../kit/elan-organ/rx-sub-hook.js';
import { msgStoreOf } from '../../../kit/coord-homeostasis/live.js';
import { doorsFor } from '../../../msg/order-doors.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/silence-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-RX-OPEN-73H-LADDER-EXHAUSTED-REPAIR',
  title: 'Aged exhausted orders reach their own doors and the overdue order ledger',
  async run(ctx) {
    const policy = loadDoctor().policy;
    const ladder = policy.escalation!;
    const mappings = [
      ['supply','supply','BRD','brd-ready-refill'], ['hands','supply','DSP','dsp-reassign'],
      ['impl','impl','RUN-DOCTOR','relaunch'], ['pregate','test','GATE-DESK','gate-room-request'],
      ['review','review','REVIEW-LOOP','reviewer-swap'], ['judge','judge','JUDGE-BUTLER','judge-sign'],
      ['train','land','TRAIN-MANAGER','land-repair'], ['land','land','TRAIN-MANAGER','land-repair'],
      ['rail-install','rail-install','TC','rail-now'],
    ] as const;
    for (const [id, stage, to, ref] of mappings) {
      const order = rxOrder({ stage, cause_key: `stage-capacity:${id}` }, ladder, loadRxLeverPolicy().levers, doorsFor);
      if (!('to' in order) || order.to !== to || order.ref !== `act:${ref}`)
        return simWorldFailure(JSON.stringify({ id, order, to, ref }), 'capacity stage wrong door');
    }
    const at = Date.now();
    for (const [cause, stage, age, to, ref] of [
      ['land-park-conflict','land',4404,'TRAIN-MANAGER','land-repair'],
      ['stage-capacity:hands','supply',1962,'DSP','dsp-reassign'],
    ] as const) {
      const root = join(ctx.universeRoot, cause.replace(':', '-'));
      mkdirSync(doctorHome(root), { recursive: true });
      const receiver = policy.receivers?.[to];
      if (receiver) {
        const tick = join(root, 'loop-agents', receiver.tick);
        mkdirSync(join(tick, '..'), { recursive: true });
        writeFileSync(tick, '{}'); utimesSync(tick, new Date(at), new Date(at));
      }
      const metric = stage === 'land' ? 'lands_per_hour' : 'stage_throughput:hands';
      const episode: Episode = { id: `${cause}@repair`, stage, owner: 'TC', action: 'Restore throughput', cause_key: cause,
        metric, bound: 1, below: true, score: 0, verify: `${metric} >= 1`, due_at: new Date(at - MINUTE).toISOString(),
        opened: at - age * MINUTE, failures: 2, checked: at - MINUTE,
        rung: (ladder.causes[cause] ?? ladder.default).rungs.length + 1, state: 'failed', hosts: [] };
      writeFileSync(join(doctorHome(root), 'state.json'), JSON.stringify({ episodes: [episode], sample: null, missed: 0 }));
      const facts: Facts = { at, throughputAt: null, overloadedHosts: [], metrics: { [metric]: 0 },
        risk: { at: new Date(at).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} } };
      const result = await runDoctorNode({ nodeInput: { operation: 'act' }, input: { vars: { stateRoot: root } },
        outputs: { observe: { facts }, judge: { candidate: episode, draft: episode } } });
      const store = new MsgStore(msgStoreOf(root));
      try {
        const rows = store.db.query('SELECT id, recipient, refs_json, deadline_at, done_when FROM msg_messages WHERE intent = ?').all('request') as Array<{id:number;recipient:string;refs_json:string;deadline_at:string;done_when:string}>;
        const row = rows[0];
        if (!('report' in result) || result.report?.outcome !== 'ladder-exhausted' || rows.length !== 1 || row?.recipient !== to ||
            !JSON.parse(row.refs_json).includes(`act:${ref}`) || row.done_when !== episode.verify ||
            row.deadline_at !== new Date(at + policy.due_min * MINUTE).toISOString())
          return simWorldFailure(JSON.stringify({ cause, age, result, rows }), 'doctor order');
        const graph = 'silence-watch-agent';
        const { card } = readGraphBody(graph);
        const federation = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: [to] }] });
        const body = createBody({ card, stateRoot: root }, { ...liveDeps(root, card.address, msgStoreOf(root), federation),
          readers: () => new Map(), stalled: () => [], releasePhase: () => null, mainRed: () => null, post: () => null, ring: () => false });
        const ports = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
        const tick = async (minute: number) => (await graphBodyTick(graph, { stateRoot: root, body, ports, now: new Date(at + minute * MINUTE) })).report;
        const first = await tick(policy.due_min + 1);
        const second = await tick(policy.due_min + 2);
        const alerts = store.db.query('SELECT message_id, stage, target FROM msg_sla_alerts WHERE message_id = ?').all(row.id) as Array<{message_id:number;stage:string;target:string}>;
        if (first.due_cards !== 1 || second.due_cards !== 0 || alerts.length !== 1 || alerts[0]?.stage !== 'due' || alerts[0].message_id !== row.id || alerts[0].target !== 'TC')
          return simWorldFailure(JSON.stringify({ cause, age, first, second, alerts }), 'overdue succession');
        store.recordReceipt({ messageId: row.id, recipient: to, state: 'done', source: 'ledger', evidence: 'verified' });
        const closed = await tick(policy.due_min + 3);
        if (closed.due_cards !== 0 || !store.listReceipts({ messageId: row.id }).some(r => r.state === 'done'))
          return simWorldFailure(JSON.stringify({ cause, closed }), 'order closure');
        ctx.recorder.event('doctor.order.succession', { cause, age, order: row, alerts });
      } finally { store.close(); }
    }
    return { ok: true };
  },
}];
