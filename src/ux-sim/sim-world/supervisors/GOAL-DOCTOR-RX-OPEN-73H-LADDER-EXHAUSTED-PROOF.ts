import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cycle, doctorHome, type Episode } from '../../../kit/bottleneck-doctor/cycle.js';
import { MINUTE, type Facts } from '../../../kit/bottleneck-doctor/index.js';
import { livePorts, loadDoctor } from '../../../kit/bottleneck-doctor/live.js';
import { msgStoreOf } from '../../../kit/coord-homeostasis/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DOCTOR-RX-OPEN-73H-LADDER-EXHAUSTED-PROOF',
  title: 'An exhausted 73-hour prescription reaches the action door once',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { policy } = loadDoctor();
    const at = Date.parse('2026-12-20T00:15:00Z');
    const tickFile = join(root, 'loop-agents', policy.receivers!['TRAIN-MANAGER']!.tick);
    mkdirSync(join(tickFile, '..'), { recursive: true });
    writeFileSync(tickFile, '{}');
    utimesSync(tickFile, new Date(at), new Date(at));
    const episode: Episode = {
      id: 'land-park-conflict@synthetic', stage: 'land', owner: 'TC', action: 'Restore throughput',
      cause_key: 'land-park-conflict', metric: 'lands_per_hour', bound: 1, below: true, score: 0,
      verify: 'lands_per_hour >= 1', due_at: new Date(at - MINUTE).toISOString(),
      opened: at - 73 * 60 * MINUTE, failures: 2, checked: at - MINUTE,
      rung: (policy.escalation!.causes['land-park-conflict'] ?? policy.escalation!.default).rungs.length + 1, state: 'failed', hosts: [],
    };
    const file = join(doctorHome(root), 'state.json');
    mkdirSync(doctorHome(root), { recursive: true });
    writeFileSync(file, JSON.stringify({ episodes: [episode], sample: null, missed: 0 }));
    const tick = (when: number) => {
      const facts: Facts = { at: when, throughputAt: null, overloadedHosts: [], metrics: { lands_per_hour: 0 },
        risk: { at: new Date(when).toISOString(), schema: 'risk-phase@1', phase: 'test', sources: {} } };
      return cycle(root, facts, episode, episode, policy, livePorts(root, when));
    };
    const mail = () => {
      const store = openMsgStore(msgStoreOf(root));
      try {
        return store.db.query('SELECT recipient, intent, refs_json, needs_ack, deadline_at, done_when, body FROM msg_messages').all() as
          { recipient: string; intent: string; refs_json: string; needs_ack: number; deadline_at: string; done_when: string; body: string }[];
      } finally { store.close(); }
    };
    const first = tick(at);
    const rows = mail();
    const again = tick(at + MINUTE);
    const state = JSON.parse(readFileSync(file, 'utf8')).episodes[0] as Episode;
    const row = rows[0];
    const ok = first.outcome === 'ladder-exhausted' && again.outcome === 'ladder-exhausted' &&
      rows.length === 1 && mail().length === 1 && row?.recipient === 'TRAIN-MANAGER' && row.intent === 'request' &&
      row.needs_ack === 1 && JSON.parse(row.refs_json).includes('act:land-repair') &&
      row.deadline_at === new Date(at + policy.due_min * MINUTE).toISOString() && row.done_when === episode.verify &&
      row.body.includes('land-repair-lane') && !row.body.includes(episode.action) &&
      state.exhausted_requested === true && state.owner === 'TC';
    ctx.recorder.event('exhausted-prescription', { first, again, rows, state });
    return ok ? { ok: true } : { ok: false, reason: 'Expected one actionable exhausted-ladder order', diff: JSON.stringify({ first, again, rows, state }) };
  },
}];
