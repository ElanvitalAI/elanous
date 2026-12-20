import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cycle, doctorHome, type Episode } from '../../../kit/bottleneck-doctor/cycle.js';
import { MINUTE, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { livePorts, loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { msgStoreOf } from '../../../kit/coord-homeostasis/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const doctorRxCases = [
  ['review-hold', 'review', 'TRAIN-MANAGER', null, false],
  ['review-hold', 'review', 'TRAIN-MANAGER', null, false, true],
  ['land-park-conflict', 'land', 'TRAIN-MANAGER', 'act:land-repair', false],
  ['land-park-conflict', 'land', 'TRAIN-MANAGER', 'act:land-repair', false, true],
  ['land-park-conflict', 'land', 'TRAIN-MANAGER', 'act:land-repair', true, true],
  ['land-park-conflict', 'land', 'TRAIN-MANAGER', 'act:land-repair', true],
  ['land-ratchet', 'land', 'OP', 'cause:land-ratchet', true],
  ['idle-hands', 'supply', 'DSP', 'act:dsp-reassign', false],
  ['land-ratchet', 'land', 'OP', 'cause:land-ratchet', false],
] as const;

export async function runDoctorRx({ universeRoot, cases = doctorRxCases }: {
  universeRoot: string; cases?: readonly (typeof doctorRxCases)[number][];
}) {
  const { policy } = loadDoctor();
  const ladder = policy.escalation!;
  const now = Date.parse('2026-12-20T00:15:00Z');
  for (const [cause, stage, to, ref, exhausted, stalled] of cases) {
    const root = join(universeRoot, cause, stalled ? 'stalled' : 'fresh', exhausted ? 'spent' : 'rung');
    const file = join(doctorHome(root), 'state.json');
    mkdirSync(doctorHome(root), { recursive: true });
    const receiver = policy.receivers?.[to];
    if (receiver) {
      const tickFile = join(root, 'loop-agents', receiver.tick);
      mkdirSync(join(tickFile, '..'), { recursive: true });
      writeFileSync(tickFile, '{}');
      const stamp = new Date(now - (stalled ? receiver.fresh_min + 1 : 0) * MINUTE);
      utimesSync(tickFile, stamp, stamp);
    }
    const metric = stage === 'review' ? 'review_held_prs' : stage === 'land' ? 'lands_per_hour' : 'idle_with_work';
    const last = (ladder.causes[cause] ?? ladder.default).rungs.length + 1;
    const episode: Episode = { id: `${cause}@seed`, stage, owner: stage === 'review' ? 'REVIEW-LOOP' : 'TC', action: 'Restore throughput', cause_key: cause,
      metric, bound: 1, below: stage === 'land', score: 0, verify: `${metric} ${stage === 'land' ? '>=' : '<'} 1`,
      due_at: new Date(now - MINUTE).toISOString(), opened: now - ladder.escalate_after_min * MINUTE,
      failures: 2, checked: now - MINUTE, rung: exhausted ? last : ref === null ? 2 : last - 1, state: 'failed', hosts: [] };
    writeFileSync(file, JSON.stringify({ episodes: [episode], sample: null, missed: 0 }));
    const state = (): Episode => JSON.parse(readFileSync(file, 'utf8')).episodes[0];
    const tick = (at: number) => {
      const facts: Facts = { at, throughputAt: null, overloadedHosts: [], metrics: { [metric]: stage === 'land' ? 0 : 2 },
        risk: { at: new Date(at).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} } };
      return cycle(root, facts, episode, episode, policy, livePorts(root, at));
    };
    const mail = () => {
      const store = openMsgStore(msgStoreOf(root));
      try {
        return store.db.query('SELECT recipient, intent, refs_json, needs_ack, deadline_at, done_when, body FROM msg_messages').all() as
          { recipient: string; intent: string; refs_json: string; needs_ack: number; deadline_at: string; done_when: string; body: string }[];
      } finally { store.close(); }
    };
    const first = tick(now);
    const sent = mail();
    const row = sent.find(m => m.recipient === to);
    const fail = (why: string) => simWorldFailure(JSON.stringify({ cause, first, sent, state: state(), after: mail() }), why);
    if (first.outcome !== (exhausted ? 'ladder-exhausted' : 'escalated')) return fail('Wrong ladder step');
    const missing = `${to} has no door for ${cause}@${stage}`;
    if (ref === null && (!sent.some(m => m.recipient === 'OP' && m.intent === 'alert' &&
        m.body === `no-act-door: ${missing}` && JSON.parse(m.refs_json).includes(`cause:${cause}`)) ||
        first.no_act_door !== missing)) return fail('Missing owner-specific structural card');
    if (stalled) {
      const reason = ref === null ? missing : 'door owner TRAIN-MANAGER stalled — land-park-conflict';
      const delivery = sent.find(m => m.recipient === 'RUN-DOCTOR');
      if (sent.length !== 3 || !delivery?.body.startsWith('[detour · TRAIN-MANAGER tick') ||
          !delivery.body.includes(ref === null ? 'Take over the review-hold queue' : 'land-repair-lane') || delivery.refs_json.includes('act:') ||
          delivery.intent !== 'request' || (!exhausted && first.rx?.delivered_to !== 'RUN-DOCTOR') ||
          !sent.some(m => m.recipient === 'COS' && m.body.includes('went to RUN-DOCTOR')) ||
          !sent.some(m => m.recipient === 'OP' && m.intent === 'alert' && m.body.endsWith(reason)) ||
          first.no_act_door !== reason) return fail('Expected stand-in, COS note and structural card');
      tick(now + MINUTE);
      if (mail().length !== 3 || state().no_act_door !== reason) return fail('Detour must persist without duplicate mail');
      continue;
    }
    if (sent.length !== (ref === null ? 2 : 1) || !row) return fail('Wrong prescription owner');
    if (ref === null) {
      if (!row.body.startsWith('Take over the review-hold queue and route each held PR to repair or landing.') ||
          row.refs_json.includes('act:') || row.intent !== 'request') return fail('Keep the named rung action without a foreign door');
      tick(now + MINUTE);
      if (mail().length !== 2 || state().no_act_door !== missing) return fail('Expected one delivery and one card across ticks');
      continue;
    }
    if (!JSON.parse(row.refs_json).includes(ref)) return fail('Missing policy reference');
    if (stage === 'land' && to !== 'OP' && (!row.body.includes('land-repair-lane') ||
        row.body.includes('TC fires') || row.body.includes(episode.action))) return fail('Use the door action');
    if (to === 'OP') {
      if (row.intent !== 'alert' || !first.no_act_door || state().no_act_door !== first.no_act_door ||
          row.body !== `no-act-door: ${cause}@${stage} — ${first.no_act_door}`) return fail('Missing structural reason');
      if (!exhausted) {
        writeFileSync(file, JSON.stringify({ episodes: [{ ...state(), state: 'failed' }], sample: null, missed: 0 }));
      }
    } else if (row.intent !== 'request' || !row.needs_ack || row.done_when !== episode.verify ||
        row.deadline_at !== new Date(now + policy.due_min * MINUTE).toISOString()) return fail('Missing order terms');
    if (exhausted || to === 'OP') {
      const reports = [tick(now + ladder.escalate_after_min * MINUTE), tick(now + (ladder.escalate_after_min + 1) * MINUTE)];
      if (reports.some(r => r.outcome !== 'ladder-exhausted') || !state().exhausted_requested || mail().length !== 1)
        return fail('Exhaustion must send once per case');
      if ([...(exhausted ? [first] : []), ...reports].some(r => r.new_owner !== undefined) || state().owner !== 'TC')
        return fail('Exhaustion must not reassign TC to itself');
    }
  }
  return { ok: true } as const;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-RX-OPEN-73H-LADDER-EXHAUSTED',
  title: 'Doctor orders reach the action door and missing doors raise one structural alert',
  run: runDoctorRx,
}];
