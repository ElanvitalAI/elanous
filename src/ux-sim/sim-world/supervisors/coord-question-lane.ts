// SIM-WORLD supervisors · LOOP-READ-INCIDENT ⊕ COORD-QUESTION-LANE (대표 11-30 13:5x «처방 추천대로» · COS #232684 waited 21 min).
//   SUP-READ-INCIDENT   — a loop agent (the real COS card) whose queue read throws: 3 ticks → ONE incident (owner GUARDIAN ·
//                         one bus line naming TC · AUD · 0 mail to OP) · the same cause on later ticks folds into it (merge
//                         count) · reading again closes it with the closing bus line. The exception text rides the incident.
//   SUP-COORD-Q-FIRST   — a coordinator question + 3 machine notices (scheduled wake · promise digest · urgent machine mail)
//                         through the REAL notice producer → the incident, then the question, before ordinary notices.
//   SUP-COORD-Q-SLA     — the question unanswered 10 min → ONE «OP 가 아직 못 봄» reply to the asker · 0 mail to COS · 0 incident.
// Seeds ctx.seed … vary the tick counts and the minutes. Expectations are literals (rule 11).
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { createChildNoticeProducers } from '../../../tui/core/notice-producers.js';
import { readCoordQuestionPolicy, sweepCoordQuestionSla } from '../../../tui/coord-question-lane.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const T0 = Date.parse('2026-11-30T13:30:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-READ-INCIDENT',
    title: 'loop read exception 3 ticks → incident 1 (owner GUARDIAN · bus 1 line · OP question 0) · same cause again → folded · recovery → closed',
    async run(ctx) {
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
        const root = join(ctx.universeRoot, `read-${seed}`); mkdirSync(root, { recursive: true });
        const card = loadCard('steward-mail');
        const sent: IncidentNotice[] = []; const posts: Array<{ key: string; to: string }> = []; const bus: Array<{ key: string; body: string; refs: readonly string[] }> = [];
        const incidents: IncidentIo = { stateRoot: root, policy: loadIncidentPolicy().policy!, notify: n => { sent.push(n); } };
        const ports: AgentPorts = {
          memory: fileAgentMemory(root, card.id, card.supervisor), beat: () => undefined, llm: null, incidents,
          post: (key, to) => { posts.push({ key, to }); return posts.length; },
          busLine: l => { if (!bus.some(b => b.key === l.key)) bus.push({ key: l.key, body: l.body, refs: l.refs }); },
        };
        let tickNo = 0;
        // the msg store is locked: every read throws the same cause (the tick number changes · the signature does not)
        const broken: AgentBody = { observe: () => { const e = new Error(`SQLITE_BUSY: database is locked (attempt ${tickNo})`); e.stack = `Error: ${e.message}\n    at depth (/r/src/loop-agent/v3/mail-queue-kind.ts:712:41)`; throw e; }, plan: () => [], actions: {} };
        const fine: AgentBody = { observe: () => ({ kpi: 0, subjects: [], facts: ['대기열 0'] }), plan: () => [], actions: {} };
        const failTicks = 3 + seed % 5; // 3…7 unreadable ticks
        const lostOn: number[] = [];
        for (let i = 0; i < failTicks; i++) { tickNo = i + 1; if ((await tickAgent(card, broken, ports, new Date(T0 + seed * 60_000 + i * 5 * 60_000))).subjectLost) lostOn.push(i + 1); }
        const open = readIncidents(incidents);
        if (JSON.stringify(lostOn) !== '[3]') return fail('not-raised-once', `seed ${seed}: subjectLost on ${JSON.stringify(lostOn)} (want [3])`);
        if (open.length !== 1) return fail('incident-count', `seed ${seed}: ${open.length} incidents (want 1)`);
        if (open[0]!.owner !== 'GUARDIAN') return fail('wrong-owner', `seed ${seed}: owner ${open[0]!.owner}`);
        if (open[0]!.meta.count !== failTicks - 2) return fail('not-folded', `seed ${seed}: merge count ${open[0]!.meta.count} (want ${failTicks - 2})`);
        if (!open[0]!.meta.detail.includes('SQLITE_BUSY: database is locked') || !open[0]!.meta.detail.includes('src/loop-agent/v3/mail-queue-kind.ts:712')) return fail('exception-hidden', `seed ${seed}: ${open[0]!.meta.detail}`);
        if (sent.map(n => n.to).join(',') !== 'GUARDIAN') return fail('mail-fanout', `seed ${seed}: incident mail ${JSON.stringify(sent.map(n => n.to))} (want GUARDIAN only)`);
        if (posts.some(p => p.to === 'OP') || sent.some(n => n.to === 'OP')) return fail('op-question', `seed ${seed}: mail to OP`);
        if (bus.length !== 1 || !['seat:GUARDIAN', 'seat:TC', 'seat:AUD'].every(r => bus[0]!.refs.includes(r))) return fail('bus-line', `seed ${seed}: ${JSON.stringify(bus)}`);
        await tickAgent(card, fine, ports, new Date(T0 + seed * 60_000 + failTicks * 5 * 60_000));
        const after = readIncidents(incidents);
        if (after.map(i => i.state).join(',') !== 'resolved') return fail('not-closed', `seed ${seed}: ${after.map(i => i.state).join(',')}`);
        const lines: Array<{ key: string; body: string; refs: readonly string[] }> = [...bus]; // re-read after the recovery tick (no narrowing)
        if (lines.length !== 2 || lines[1]!.refs[0] !== `incident:${open[0]!.key}` || !lines[1]!.body.includes('닫힘')) return fail('close-line', `seed ${seed}: ${JSON.stringify(lines)}`);
        ctx.recorder.event('sup:read-incident', { seed, failTicks, merged: open[0]!.meta.count });
      }
      return { ok: true };
    },
  },
  {
    id: 'SUP-COORD-Q-FIRST',
    title: 'coordinator question + 3 machine notices → the incident precedes the question, then ordinary machine notices',
    async run(ctx) {
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
        let t = T0 + seed * 1_000;
        const queue = createNextTuiQueue({ log: () => {}, turnLifeLog: () => {}, now: () => t });
        const producers = createChildNoticeProducers(queue);
        const at = () => new Date(t).toISOString();
        // three machine notices first (arrival order varies by seed)
        const machine = [
          () => queue.enqueueNotice(`예약 깨움 seed ${seed}`, 'scheduled-wake'),
          () => queue.enqueueNotice(`약속 다이제스트 seed ${seed}`, 'event-watch'),
          () => producers.seatMessageArrived({ id: 900 + seed, sender: 'BLOCK-CLOCK', fromSeat: 'BLOCK-CLOCK', recipient: 'OP', kind: 'alert', intent: 'alert', createdAt: at(), body: `🚨 machine clock seed ${seed}` }),
        ];
        for (let i = 0; i < 3; i++) { machine[(i + seed) % 3]!(); t += 1_000; }
        const asker = ['TC', 'BRD', 'COS', 'JUD', 'UX'][seed % 5]!;
        const q = producers.seatMessageArrived({ id: 1_000 + seed, sender: asker, fromSeat: asker, recipient: 'OP', kind: 'request', intent: 'request', createdAt: at(), body: `${asker} 질문 seed ${seed}: 어느 칸 먼저?` });
        if (!q) return fail('question-not-queued', `seed ${seed}`);
        if (q.mailRank !== 2 || q.passive === true) return fail('question-not-in-lane', `seed ${seed}: rank ${q.mailRank} passive ${q.passive}`);
        // OP-TURN-KPI-FIRST (#42107): an incident is first-class, ahead of coordinator questions.
        const incident = queue.dequeueActionable();
        if (incident.kind !== 'submit' || !incident.text.includes(`machine clock seed ${seed}`))
          return fail('incident-not-first', `seed ${seed}: ${incident.kind}`);
        const next = queue.dequeueActionable();
        if (next.kind !== 'submit' || next.id !== q.id) return fail('question-not-first', `seed ${seed}: next ${next.kind === 'submit' ? next.text.slice(0, 60) : next.kind}`);
        ctx.recorder.event('sup:coord-q-first', { seed, asker });
      }
      return { ok: true };
    },
  },
  {
    id: 'SUP-COORD-Q-SLA',
    title: 'coordinator question unanswered 10 min → ONE «OP 가 아직 못 봄» reply to the asker · COS 0 · incident 0',
    async run(ctx) {
      const p = readCoordQuestionPolicy();
      if (!p) return fail('policy-off', 'graphs/policies/coord-question-lane.yaml did not parse');
      for (const seed of [ctx.seed, ctx.seed + 1, ctx.seed + 2, ctx.seed + 3, ctx.seed + 4]) {
        const root = join(ctx.universeRoot, `sla-${seed}`); mkdirSync(root, { recursive: true });
        const store = openMsgStore(join(root, 'messages.db'));
        try {
          const asker = ['TC', 'BRD', 'COS', 'JUD', 'UX'][seed % 5]!;
          const q = store.post({ from: asker, to: 'OP', kind: 'request', body: `${asker} 질문 seed ${seed}` });
          const t0 = Date.parse(q.createdAt);
          const senders = { subCoordinators: new Set(['TC', 'BRD', 'JUD', 'UX', 'MK']), loopAgents: new Set<string>() };
          if (sweepCoordQuestionSla(store, 'OP', t0 + 9 * 60_000, { policy: p, senders }).length !== 0) return fail('early-reply', `seed ${seed}`);
          const waited = 10 + seed % 7;
          const r = sweepCoordQuestionSla(store, 'OP', t0 + waited * 60_000, { policy: p, senders });
          const again = sweepCoordQuestionSla(store, 'OP', t0 + (waited + 3) * 60_000, { policy: p, senders });
          if (r.length !== 1 || again.length !== 0) return fail('reply-count', `seed ${seed}: ${r.length} then ${again.length} (want 1 then 0)`);
          const reply = store.getMessage(r[0]!.replyId)!;
          if (reply.to !== asker || reply.from !== 'OP-QUEUE' || !reply.body.includes(`OP 가 아직 못 봄(대기 ${waited}분)`)) return fail('reply-shape', `seed ${seed}: ${reply.from}→${reply.to} ${reply.body}`);
          const toCos = asker === 'COS' ? store.list('COS', 0, 100).filter(m => m.id !== reply.id).length : store.list('COS', 0, 100).length;
          if (toCos !== 0) return fail('cos-hop', `seed ${seed}: ${toCos} mail to COS`);
          if (existsSync(join(root, 'cases'))) return fail('incident-raised', `seed ${seed}: a case ledger appeared`);
          ctx.recorder.event('sup:coord-q-sla', { seed, asker, waited });
        } finally { store.close(); }
      }
      return { ok: true };
    },
  },
];
