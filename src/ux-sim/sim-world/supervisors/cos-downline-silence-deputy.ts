// COS-DOWNLINE-SILENCE-DEPUTY — COS observe reads down 4 owners' last-tick.json (primary KPI · acted · age);
// breach + 3 ticks of acted=0 -> 1-line request to liaison deputy in the shared ledger.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createMailQueueBody, liveMailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'COS-DOWNLINE-SILENCE-DEPUTY',
    title: 'COS downline 4 owners violation + 3-tick silence -> 1-line deputy request',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'cos-downline');
      const storePath = join(root, 'messages.db');
      mkdirSync(root, { recursive: true });
      let now = new Date('2026-12-25T10:00:00.000Z');

      const writeTick = (agentId: string, body: unknown) => {
        const dir = join(root, 'loop-agents', agentId);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'last-tick.json'), typeof body === 'string' ? body : JSON.stringify(body));
      };
      const box = (to: string) => {
        const store = new MsgStore(storePath, { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
        try { return store.list(to, 0, 100); } finally { store.close(); }
      };

      const card = loadCard('steward-mail');
      const env = { stateRoot: root, card };
      const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'COS', 'REVIEW-LOOP', 'TRAIN-MANAGER', 'GATE-DESK', 'GUARDIAN'] }] });
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), beat: () => undefined, post: () => 1 };
      const live = liveMailQueueDeps(env, { storePath, ladder });

      const runTick = async () => {
        now = new Date(now.getTime() + 10 * 60_000);
        const body = createMailQueueBody(env, {
          ...live,
          stewardTick: async () => null,
          jev: async () => null,
          recommend: async () => null,
          pointer: () => null,
          crownItems: () => [],
          routing: () => null,
          unanswered: () => [],
          calibration: () => null,
          clock: () => now.getTime(),
        });
        return supervisorTick(card, body, ports, now);
      };

      const t0 = now.toISOString();
      // U1: TRAIN-MANAGER lands 6/50 (breach) + acted=0
      writeTick('train-manager', { at: t0, kpi: 6, kpiOk: false, kpiLine: 'lands_per_hour 6 /h (target ≥ 50)', acted: [] });
      // E1: GATE-DESK breaching, but acted >= 1 -> 0 handoffs
      writeTick('gate-desk', { at: t0, kpi: 12, kpiOk: false, kpiLine: 'pregate_waiting 12 PR (target ≤ 3)', acted: ['scale:up'] });
      // REVIEW-LOOP breaching + acted=0 for 2 ticks, then acts on tick 3 -> 0 handoffs
      writeTick('review-loop', { at: t0, kpi: 9, kpiOk: false, kpiLine: 'review_waiting 9 (target ≤ 2)', acted: [] });
      // JUDGE-BUTLER invalid at (unknown age) while breaching + acted=0 -> isolated, never treated as age 0 or ok, 0 handoffs, does not block TRAIN-MANAGER
      writeTick('judge-butler', { at: 'invalid-at', kpi: 10, kpiOk: false, kpiLine: 'judge_waiting 10 (target ≤ 2)', acted: [] });

      await runTick();
      const after1 = box('REVIEW-LOOP').filter(m => m.refs?.includes('steward-mail:downline-deputy'));
      if (after1.length !== 0) {
        return simWorldFailure(`tick 1 should have 0 handoffs, got ${after1.length}`, 'premature handoff on tick 1');
      }

      await runTick();
      const after2 = box('REVIEW-LOOP').filter(m => m.refs?.includes('steward-mail:downline-deputy'));
      if (after2.length !== 0) {
        return simWorldFailure(`tick 2 should have 0 handoffs, got ${after2.length}`, 'premature handoff on tick 2');
      }

      // Tick 3: REVIEW-LOOP acts, so its streak resets; TRAIN-MANAGER stays silent -> 3rd tick triggers handoff to REVIEW-LOOP
      writeTick('review-loop', { at: now.toISOString(), kpi: 9, kpiOk: false, kpiLine: 'review_waiting 9 (target ≤ 2)', acted: ['review:pr-1'] });
      await runTick();

      const tmHandoffs = box('REVIEW-LOOP').filter(m => m.refs?.includes('steward-mail:downline-deputy'));
      const gateHandoffs = box('GUARDIAN').filter(m => m.refs?.includes('steward-mail:downline-deputy'));
      const reviewHandoffs = box('TRAIN-MANAGER').filter(m => m.refs?.includes('steward-mail:downline-deputy'));
      const judgeHandoffs = box('GATE-DESK').filter(m => m.refs?.includes('owner:JUDGE-BUTLER'));

      if (tmHandoffs.length !== 1) {
        return simWorldFailure(`expected 1 handoff to REVIEW-LOOP after 3 silent breach ticks, got ${tmHandoffs.length}`, 'missing deputy handoff');
      }
      const req = tmHandoffs[0]!;
      if (req.from !== 'COS' || req.kind !== 'request' || !req.refs?.includes('owner:TRAIN-MANAGER') || !req.refs?.includes('deputy:REVIEW-LOOP') || !req.body.includes('TRAIN-MANAGER') || !req.body.includes('6 /h') || !req.body.includes('last tick 30m ago') || req.body.includes('\n') || req.body.includes('\r')) {
        return simWorldFailure(`unexpected handoff row: ${JSON.stringify({ from: req.from, kind: req.kind, refs: req.refs, body: req.body })}`, 'malformed handoff request');
      }
      if (judgeHandoffs.length !== 0) {
        return simWorldFailure(`expected 0 handoffs for JUDGE-BUTLER with unknown age (invalid at), got ${judgeHandoffs.length}`, 'unknown age treated as valid');
      }
      if (gateHandoffs.length !== 0) {
        return simWorldFailure(`E1: expected 0 handoffs for active GATE-DESK, got ${gateHandoffs.length}`, 'acted owner handed off');
      }
      if (reviewHandoffs.length !== 0) {
        return simWorldFailure(`expected 0 handoffs for REVIEW-LOOP after acting on tick 3, got ${reviewHandoffs.length}`, 'streak did not reset on act');
      }

      // Tick 4: still breaching + silent -> must not duplicate the handoff
      await runTick();
      const after4 = box('REVIEW-LOOP').filter(m => m.refs?.includes('steward-mail:downline-deputy'));
      if (after4.length !== 1) {
        return simWorldFailure(`expected 1 handoff after tick 4 (no duplicate), got ${after4.length}`, 'duplicate handoff on tick 4');
      }

      ctx.recorder.event('cos.downline.deputy', {
        tmHandoffs: tmHandoffs.length,
        gateHandoffs: gateHandoffs.length,
        reviewHandoffs: reviewHandoffs.length,
        after4: after4.length,
      });
      return { ok: true };
    },
  },
];
