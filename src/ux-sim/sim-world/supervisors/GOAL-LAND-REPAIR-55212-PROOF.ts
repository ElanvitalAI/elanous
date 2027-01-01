// GOAL-LAND-REPAIR-55212-PROOF — proves the four COS downline-silence behaviors missing on main:
// 1) missing/unreadable observations reset streaks, 2) distinct observation timestamps only,
// 3) crash-safe deduplication across MsgStore + fed-health-ledger, 4) simultaneous handoffs + P1 metric for all 4 owners.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readFedHealthPolicy, readFedHealthRows } from '../../../kit/fed-health-ledger/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createMailQueueBody, liveMailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-55212-PROOF',
    title: 'COS downline silence: missing/unreadable reset, distinct timestamps, crash-safe dedupe, 4-owner P1 metric',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'cos-downline-55212');
      const storePath = join(root, 'messages.db');
      mkdirSync(root, { recursive: true });
      let now = new Date('2026-12-26T10:00:00.000Z');

      const tickPath = (agentId: string) => join(root, 'loop-agents', agentId, 'last-tick.json');
      const writeTick = (agentId: string, body: unknown) => {
        const dir = join(root, 'loop-agents', agentId);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'last-tick.json'), typeof body === 'string' ? body : JSON.stringify(body));
      };
      const allHandoffMails = () => {
        const store = new MsgStore(storePath, { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
        try {
          return ['REVIEW-LOOP', 'TRAIN-MANAGER', 'GUARDIAN'].flatMap(seat =>
            store.list(seat, 0, 100).filter(m => m.refs?.includes('steward-mail:downline-deputy')),
          );
        } finally { store.close(); }
      };

      const card = loadCard('steward-mail');
      const env = { stateRoot: root, card };
      const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'COS', 'REVIEW-LOOP', 'JUDGE-BUTLER', 'TRAIN-MANAGER', 'GATE-DESK', 'GUARDIAN'] }] });
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), beat: () => undefined, post: () => 1 };
      const live = liveMailQueueDeps(env, { storePath, ladder });

      const makeBody = () => createMailQueueBody(env, {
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

      const runTick = async (advanceMs = 10 * 60_000) => {
        now = new Date(now.getTime() + advanceMs);
        return supervisorTick(card, makeBody(), ports, now);
      };

      const policy = readFedHealthPolicy();
      if (!policy) return simWorldFailure('missing fed-health policy', 'policy unavailable');

      const t0 = now.toISOString();
      // Phase 1: missing/unreadable resets streak & duplicate/older timestamps do not advance streak.
      writeTick('review-loop', { at: t0, kpi: 8, kpiOk: false, kpiLine: 'review_waiting 8 (target ≤ 0)', acted: [] });
      writeTick('judge-butler', { at: t0, kpi: 6, kpiOk: false, kpiLine: 'greens_per_hour 6 /h (target ≥ 50)', acted: [] });
      writeTick('gate-desk', { at: t0, kpi: 5, kpiOk: false, kpiLine: 'pregate_waiting 5 (target ≤ 0)', acted: ['scale:up'] });
      writeTick('train-manager', { at: t0, kpi: 6, kpiOk: false, kpiLine: 'lands_per_hour 6 /h (target ≥ 50)', acted: [] });

      await runTick(); // tick 1 at +10m
      await runTick(0); // repeated same timestamp -> must NOT count as tick 2
      await runTick(-5 * 60_000); // older timestamp -> must NOT count
      now = new Date(now.getTime() + 5 * 60_000); // restore +10m

      await runTick(); // tick 2 at +20m
      if (allHandoffMails().length !== 0) {
        return simWorldFailure(`premature handoff after 2 distinct ticks: ${allHandoffMails().length}`, 'distinct timestamp check failed');
      }

      // Tick 3: review-loop becomes missing, judge-butler becomes unreadable, train-manager acts -> all streaks reset
      rmSync(tickPath('review-loop'), { force: true });
      writeTick('judge-butler', 'broken-json');
      writeTick('train-manager', { at: now.toISOString(), kpi: 6, kpiOk: false, kpiLine: 'lands_per_hour 6 /h (target ≥ 50)', acted: ['land:1'] });
      await runTick();
      if (allHandoffMails().length !== 0) {
        return simWorldFailure(`expected 0 handoffs after missing/unreadable/act reset, got ${allHandoffMails().length}`, 'streak did not reset');
      }

      // Phase 2: all 4 owners breach silently for 2 ticks -> still 0 handoffs (proves missing/unreadable truly reset to 0)
      const tPhase2 = now.toISOString();
      writeTick('review-loop', { at: tPhase2, kpi: 8, kpiOk: false, kpiLine: 'review_waiting 8 (target ≤ 0)', acted: [] });
      writeTick('judge-butler', { at: tPhase2, kpi: 6, kpiOk: false, kpiLine: 'greens_per_hour 6 /h (target ≥ 50)', acted: [] });
      writeTick('gate-desk', { at: tPhase2, kpi: 5, kpiOk: false, kpiLine: 'pregate_waiting 5 (target ≤ 0)', acted: [] });
      writeTick('train-manager', { at: tPhase2, kpi: 6, kpiOk: false, kpiLine: 'lands_per_hour 6 /h (target ≥ 50)', acted: [] });
      await runTick();
      await runTick();
      if (allHandoffMails().length !== 0) {
        return simWorldFailure(`expected 0 handoffs after 2 ticks post-reset, got ${allHandoffMails().length}`, 'streak was not reset on missing/unreadable');
      }

      // Snapshot mail-queue-state.json before tick 3 completes handoff persistence
      const stateFile = join(root, 'loop-agents', 'steward-mail', 'mail-queue-state.json');
      const body3 = makeBody();
      now = new Date(now.getTime() + 10 * 60_000);
      await withPolicies(card.policies, async () => body3.observe({ now }));
      const preHandoffState = readFileSync(stateFile, 'utf8');
      await supervisorTick(card, makeBody(), ports, now); // tick 3: simultaneous handoffs for all 4 owners

      const mailsAfter3 = allHandoffMails();
      const healthAfter3 = readFedHealthRows(root, policy).filter(r => r.kind === 'request');
      if (mailsAfter3.length !== 4 || healthAfter3.length !== 4) {
        return simWorldFailure(`expected 4 simultaneous handoffs in mail (${mailsAfter3.length}) and health ledger (${healthAfter3.length})`, 'missing 4-owner handoff or P1 ledger row');
      }
      for (const r of healthAfter3) {
        if (r.severity !== 'P1' || !r.metric || typeof r.metric.value !== 'number' || typeof r.metric.target !== 'number') {
          return simWorldFailure(`expected P1 structured metric, got ${JSON.stringify(r)}`, 'missing P1 metric');
        }
      }

      // Phase 3: simulate crash after append before handoffAt save -> retry must NOT duplicate MsgStore or fed-health-ledger
      writeFileSync(stateFile, preHandoffState);
      await supervisorTick(card, makeBody(), ports, now);
      const mailsAfterCrashRetry = allHandoffMails();
      const healthAfterCrashRetry = readFedHealthRows(root, policy).filter(r => r.kind === 'request');
      if (mailsAfterCrashRetry.length !== 4 || healthAfterCrashRetry.length !== 4) {
        return simWorldFailure(`crash retry duplicated rows: mail=${mailsAfterCrashRetry.length} health=${healthAfterCrashRetry.length}`, 'crash-safe deduplication failed');
      }

      ctx.recorder.event('cos.downline.repair55212', {
        mails: mailsAfterCrashRetry.length,
        health: healthAfterCrashRetry.length,
        subjects: healthAfterCrashRetry.map(r => r.subject).sort(),
      });
      return { ok: true };
    },
  },
];
