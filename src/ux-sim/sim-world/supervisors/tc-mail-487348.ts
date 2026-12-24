// WATCH -> trigger dispatcher -> repair lane -> landing gate, with a fake GitHub inventory.
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadRepairPolicy } from '../../../kit/smart-merge/repair-lane.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger, requestFire, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-487348', title: 'Open PR growth uses landing repair and is remeasured',
  async run(ctx) {
    const root = ctx.universeRoot, start = Date.parse('2026-12-22T00:00:00Z'), minute = 60000;
    const head = 'a'.repeat(40), staleHead = 'c'.repeat(40), newHead = 'b'.repeat(40);
    const open = new Map<number, PrInfo>(Array.from({ length: 1000 }, (_, i) => [i + 1, { number: i + 1, head, headRef: `branch-${i + 1}`, base: 'main', draft: false, state: 'OPEN', title: 'fixture', author: 'fixture', files: [] }]));
    const db = openTriggerRegistry(root), decl = readTriggerDecl('graphs/triggers/landing-repair.yaml', process.cwd());
    registerTrigger(db, decl, { now: new Date(start), packageRoot: process.cwd() });
    setTriggerStage(db, 'landing-repair', 'live', new Date(start));
    const repairs: string[] = [];
    const tick = (at: number, unread = false) => {
      writeJsonAtomic(join(root, 'loop-agents/heal/last-tick.json'), { at: new Date(at).toISOString() });
      return catchTick(root, at, { snapshot: unread ? null : { at, count: open.size }, decisions: [], hosts: () => ['a', 'b'],
        git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
        door: () => ({ rc: 0, out: '' }), surgery: {
          wake: (graph, reason, time) => requestFire(db, graph, time, reason) ? true : 'not requested',
          value: () => 'not asked', repair: cell => { repairs.push(cell.id); return cell.id; },
        } });
    };
    try {
      tick(start);
      // GitHub receives 33 new PRs, four with stale branches eligible for repair.
      for (let n = 1001; n <= 1033; n++) open.set(n, { number: n, head: n <= 1004 ? staleHead : head, headRef: `branch-${n}`, base: 'main', draft: false, state: 'OPEN', title: 'fixture', author: 'fixture', files: [] });
      const path = join(root, 'loop-agents/fed-auditor/catch/heal.json');
      const state = readJson<any>(path)!;
      state.episodes['Open PR growth:open-prs'] = { key: 'watch:Open PR growth:open-prs', line: 'Open PR growth', ref: 'open-prs', evidence: '1000 to 1033', owner: 'RECOVERY', recipe: { owner: 'RECOVERY', actions: ['recovery'] }, opened: start, deadline: start + 5 * minute, rung: 0, status: 'open', dispatched: true };
      writeJsonAtomic(path, state);
      const growth = tick(start + 60 * minute);
      const episode = () => readJson<any>(path)!.episodes['Open PR growth:open-prs'];
      const after = episode();
      tick(start + 60 * minute);
      tick(start + 66 * minute, true);
      const unread = episode().status;
      let executions = 0, repaired = 0, landed = 0;
      const now = new Date(start + 67 * minute), policy = loadRepairPolicy();
      if (!policy) return simWorldFailure('repair policy unreadable');
      const deps = { now: () => now, vars: { stateRoot: root, seatState: root }, railLoad5: () => 0,
        probes: { ...defaultConditionProbes(), now: () => now },
        runLiveness: async () => ({ alive: true, startedAt: now.toISOString(), why: 'fixture' }),
        runGraph: async () => {
          executions++;
          const lane = await repairRun({ stateRoot: root, now, prs: [...open.values()], policy, incident: null, behind: h => h === staleHead ? policy.staleBehind : 0, post() {},
            // Git merge/push is the external device; it cannot close a PR.
            repair: t => { const pr = open.get(t.pr)!; pr.head = newHead; return { pr: t.pr, head: t.head, result: 'repaired', why: 'fake push', newHead }; } });
          repaired += lane.outcomes.filter(o => o.result === 'repaired').length;
          // The real landing gate calls the fake GitHub merge for each repaired head.
          for (const outcome of lane.outcomes) if (outcome.result === 'repaired' && outcome.newHead) {
            const car = { pr: outcome.pr, head: outcome.newHead, files: [], changedLines: 0, priorRefusals: 0, receipt: 'fixture' };
            const receipt = { main: head, commit: newHead, prs: { [outcome.pr]: outcome.newHead }, checks: 'fixture' };
            const result = await landOwned({ ledger() {}, land: async c => { const pr = open.get(c.pr); if (!pr || pr.head !== c.head) return { landed: false, detail: 'head moved' }; open.delete(c.pr); return { landed: true, detail: 'merged' }; } }, car, receipt);
            if (result.landed) landed++;
          }
          return { status: 'done' as const, runId: 'repair-sim' };
        }, postCard: async () => 'card', scheduleAction: async () => {} };
      const events = await tickTriggers(db, deps as never, { only: 'landing-repair' });
      await tickTriggers(db, deps as never, { only: 'landing-repair' });
      const afterLanding = open.size;
      // The same +33/hour inflow persists; only the four landings bring growth below the limit.
      for (let n = 1034; n <= 1066; n++) open.set(n, { number: n, head, headRef: `branch-${n}`, base: 'main', draft: false, state: 'OPEN', title: 'fixture', author: 'fixture', files: [] });
      const measured = open.size;
      const later = tick(start + 120 * minute);
      const result = { active: growth.result.active.includes('Open PR growth:open-prs'), owner: after.owner, actions: after.recipe?.actions, status: after.status, repairs: repairs.length, unread, executions, repaired, landed, afterLanding, measured, stillActive: later.result.active.includes('Open PR growth:open-prs'), final: episode().status, events };
      ctx.recorder.event('growth-replay', result);
      if (!result.active || result.owner !== 'TC' || JSON.stringify(result.actions) !== JSON.stringify(['wake:landing-repair', 'owner-repair']) || result.status !== 'open' || repairs.length < 1 || unread === 'closed' || executions < 1 || repaired !== 4 || landed !== 4 || afterLanding !== 1029 || measured !== 1062 || result.stillActive || result.final !== 'closed') return simWorldFailure(JSON.stringify(result));
      return { ok: true };
    } finally { db.close(); }
  },
}];
