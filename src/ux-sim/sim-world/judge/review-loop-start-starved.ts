// Real review-loop tick, with deterministic clocks and fake external doors in the isolated universe.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import type { SimWorldScenario } from '../types.js';

const at = new Date('2027-01-04T01:00:00Z');
const head = (pr: number) => `${pr.toString(16).padStart(8, '0')}${'ab'.repeat(16)}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-START-STARVED',
  title: 'Review starts precede budgeted maintenance',
  async run(ctx) {
    for (const mode of ['overrun', 'short', 'checkpoint', 'slow-reclaim'] as const) {
      const root = join(ctx.universeRoot, mode); mkdirSync(root, { recursive: true });
      const card = loadCard('review-loop');
      const memory = fileAgentMemory(root, card.id, card.supervisor);
      const home = agentHome(root, card.id);
      let clock = at.getTime();
      const events: string[] = [];
      let firstSlotRead = true;
      // A completed run makes settle (and its potentially slow release) real planned maintenance.
      const st = readReviewLoopState(home);
      if (mode === 'short' || mode === 'checkpoint') st.runs.push({ pr: 52000, head: head(52000), reviewer: 'terra', startedAt: at.toISOString(), pid: null, token: 'finished', log: '', attempt: 1 });
      writeReviewLoopState(home, st);
      const deps: ReviewLoopDeps = {
        nowMs: () => clock,
        landRows: () => Array.from({ length: 8 }, (_, i) => ({ at: new Date(at.getTime() - (10 - i) * 60000).toISOString(), pr: 51000 + i, head: head(51000 + i), event: 'decision', cls: 'review-required' })),
        decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
        freeSlots: reclaim => { if (reclaim) { events.push('stale-reclaim'); clock += 120000; } if (firstSlotRead && mode === 'overrun') clock += 120000; firstSlotRead = false; return 8; },
        reclaimSlots: () => { events.push('orphan-reclaim'); clock += 120000; return { reclaimed: 1, free: 8 }; },
        result: pr => pr === 52000 ? { verdict: 'PASS', reviewer: 'terra', mustFix: [], shouldFix: [], security: [], securityReviewed: false } : null,
        alive: () => false, logTail: () => '',
        start: pr => { events.push(`start:${pr}`); return { ok: true, token: `t${pr}`, pid: pr }; },
        release: () => { events.push('release'); clock += 120000; },
        heartbeat: () => {}, stop: () => true,
        writeTriage: () => true, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot: root, card }, deps);
      const report = await tickAgent(card, { ...body, plan: (obs, tickCtx) => {
        const planned = body.plan(obs, tickCtx);
        if (mode === 'checkpoint') clock += 119999;
        return planned;
      } }, { memory, post: () => null, beat: () => {}, llm: null }, at);
      ctx.recorder.event('review-loop:tick', { mode, events, planned: report.planned, acted: report.acted, deferred: report.deferred, phaseMs: report.phaseMs, marks: memory.readState().marks });
      const starts = events.filter(e => e.startsWith('start:'));
      const mark = memory.readState().marks?.['review-loop:maintenance'];
      if (mode === 'overrun' && (starts.length !== 2 || events.includes('release') || report.acted.length !== 2 || report.planned !== 8 || report.deferred?.length !== 6 || report.phaseMs?.observe !== 120000 || report.deferred.some(line => !line.includes('리뷰 시작 예산 소진'))))
        return { ok: false, diff: `overrun: ${JSON.stringify({ events, report, mark })}` };
      if (mode === 'slow-reclaim' && (report.planned !== 8 || starts.length !== 8 || report.acted.length !== 8 || (report.deferred?.length ?? 0) !== 0 || events.some(e => e.includes('reclaim'))))
        return { ok: false, diff: `slow-reclaim: ${JSON.stringify({ events, report })}` };
      if (mode === 'short' && (starts.length !== 7 || events.at(-1) !== 'release' || report.acted.length !== 8 || report.phaseMs?.reclaim !== 120000))
        return { ok: false, diff: `short: ${JSON.stringify({ events, report })}` };
      if (mode === 'checkpoint' && (starts.length !== 7 || events.includes('release') || mark !== '["settle","52000@0000cb20abab"]' || report.phaseMs?.start !== 0))
        return { ok: false, diff: `checkpoint: ${JSON.stringify({ events, report, mark })}` };
    }
    return { ok: true };
  },
}];
