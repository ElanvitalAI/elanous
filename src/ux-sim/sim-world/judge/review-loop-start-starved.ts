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
    for (const mode of ['overrun', 'short', 'unconfirmed', 'checkpoint', 'slow-reclaim', 'brain'] as const) {
      const root = join(ctx.universeRoot, mode); mkdirSync(root, { recursive: true });
      const card = loadCard('review-loop');
      const memory = fileAgentMemory(root, card.id, card.supervisor);
      const home = agentHome(root, card.id);
      let clock = at.getTime();
      const events: string[] = [];
      let firstSlotRead = true;
      // A completed run makes settle (and its potentially slow release) real planned maintenance.
      const st = readReviewLoopState(home);
      const dead = (pr: number) => st.runs.push({ pr, head: head(pr), reviewer: 'terra', startedAt: at.toISOString(), pid: null, token: `finished-${pr}`, log: '', attempt: 1 });
      if (mode === 'short') dead(52000);
      // A run whose process still answers is not known to be dead: its slot stays counted until that is confirmed.
      if (mode === 'unconfirmed') st.runs.push({ pr: 49000, head: head(49000), reviewer: 'terra', startedAt: at.toISOString(), pid: 49000, token: 'running-49000', log: '', attempt: 1 });
      if (mode === 'checkpoint') [52000, 52001].forEach(dead);
      if (mode === 'brain') [52000, 52001, 52002, 52003, 52004].forEach(dead);
      writeReviewLoopState(home, st);
      const deps: ReviewLoopDeps = {
        nowMs: () => clock,
        landRows: () => Array.from({ length: mode === 'checkpoint' || mode === 'brain' ? 2 : 8 }, (_, i) => ({ at: new Date(at.getTime() - (10 - i) * 60000).toISOString(), pr: 51000 + i, head: head(51000 + i), event: 'decision', cls: 'review-required' })),
        decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
        freeSlots: reclaim => { if (reclaim) { events.push('stale-reclaim'); clock += 120000; } if (firstSlotRead && mode === 'overrun') clock += 120000; firstSlotRead = false; return mode === 'unconfirmed' ? 7 : 8; },
        reclaimSlots: () => { events.push('orphan-reclaim'); clock += 120000; return { reclaimed: 1, free: 8 }; },
        result: pr => pr >= 52000 ? { verdict: 'PASS', reviewer: 'terra', mustFix: [], shouldFix: [], security: [], securityReviewed: false } : null,
        alive: pid => mode === 'unconfirmed' && pid === 49000, logTail: () => '',
        start: pr => { events.push(`start:${pr}`); return { ok: true, token: `t${pr}`, pid: pr }; },
        release: () => { events.push('release'); clock += mode === 'brain' ? 200 : 120000; },
        heartbeat: () => {}, stop: () => true,
        writeTriage: () => true, post: () => null,
      };
      const body = createReviewLoopBody({ stateRoot: root, card }, deps);
      const report = await tickAgent(card, { ...body, plan: (obs, tickCtx) => {
        const planned = body.plan(obs, tickCtx);
        // The brain answers between observe and the actions and spends the rest of the tick budget (12-22: 23 dead runs, 0 settles).
        if (mode === 'checkpoint' || mode === 'brain') clock += 300000;
        return planned;
      } }, { memory, post: () => null, beat: () => {}, llm: null }, at);
      ctx.recorder.event('review-loop:tick', { mode, events, planned: report.planned, acted: report.acted, deferred: report.deferred, phaseMs: report.phaseMs, marks: memory.readState().marks });
      const starts = events.filter(e => e.startsWith('start:'));
      const mark = memory.readState().marks?.['review-loop:maintenance'];
      if (mode === 'overrun' && (starts.length !== 2 || events.includes('release') || report.acted.length !== 2 || report.planned !== 8 || report.deferred?.length !== 6 || report.phaseMs?.observe !== 120000 || report.deferred.some(line => !line.includes('리뷰 시작 예산 소진'))))
        return { ok: false, diff: `overrun: ${JSON.stringify({ events, report, mark })}` };
      if (mode === 'slow-reclaim' && (report.planned !== 8 || starts.length !== 8 || report.acted.length !== 8 || (report.deferred?.length ?? 0) !== 0 || events.some(e => e.includes('reclaim'))))
        return { ok: false, diff: `slow-reclaim: ${JSON.stringify({ events, report })}` };
      // A run confirmed dead (no process, result saved) holds no slot: all 8 free slots start, and its release comes after the starts (8 + 1 acts).
      if (mode === 'short' && (starts.length !== 8 || events.at(-1) !== 'release' || report.acted.length !== 9 || report.phaseMs?.reclaim !== 120000))
        return { ok: false, diff: 'short: ' + JSON.stringify({ starts: starts.length, acted: report.acted.length, reclaimMs: report.phaseMs?.reclaim, last: events.at(-1), events, report }) };
      const left = readReviewLoopState(home).runs.map(r => r.pr);
      // Before death is confirmed the slot is counted: one fewer start, and the running review is neither released nor dropped.
      if (mode === 'unconfirmed' && (starts.length !== 7 || events.includes('release') || !left.includes(49000)))
        return { ok: false, diff: 'unconfirmed: ' + JSON.stringify({ events, left, acted: report.acted }) };
      // A slow release spends the settles' own time: the first dead run is freed, the second waits for the next tick.
      if (mode === 'checkpoint' && (events.filter(e => e === 'release').length !== 1 || !left.includes(52001) || left.includes(52000) || mark !== '["settle","52001@0000cb21abab"]'))
        return { ok: false, diff: `checkpoint: ${JSON.stringify({ events, report, mark, left })}` };
      // Every dead run gives its slot back in the tick whose budget the brain spent, and starts still go first.
      if (mode === 'brain' && (starts.length !== 2 || events.filter(e => e === 'release').length !== 5 || left.some(pr => pr >= 52000) || mark !== undefined || events[0] !== starts[0]))
        return { ok: false, diff: `brain: ${JSON.stringify({ events, report, mark, left })}` };
    }
    return { ok: true };
  },
}];
