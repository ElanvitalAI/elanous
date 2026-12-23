import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { listFires, openTriggerRegistry, registerTrigger, retryWindow, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { triggerHealthKpi } from '../../../ops/overview-owner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIGGER-HEALTH-OWNER',
  title: 'Real trigger tick produces owner-routed health incidents in an isolated universe',
  async run(ctx) {
    const config = join(ctx.universeRoot, 'config');
    const state = join(ctx.universeRoot, 'state');
    const seat = join(ctx.universeRoot, 'seat');
    mkdirSync(config, { recursive: true }); mkdirSync(seat, { recursive: true });
    const failingGraphId = `scene-trigger-${ctx.seed}`;
    const sixHourGraphId = `scene-six-hour-${ctx.seed}`;
    const normalGraphId = `scene-normal-${ctx.seed}`;
    const retryGraphId = `scene-retry-${ctx.seed}`;
    const policy = readFileSync(new URL('../../../loops/trigger-health-owner.policy.yaml', import.meta.url), 'utf8')
      .replace('owners: {}', `owners:\n  ${failingGraphId}: SCENE-OWNER`);
    writeFileSync(join(config, 'trigger-health-owner.policy.yaml'), policy);
    setElanousConfigDir(config);
    const db = openTriggerRegistry(state);
    try {
      const goal = join(seat, 'goal');
      const declaration: TriggerDecl = { graphId: failingGraphId, file: 'scene.yaml', owner: 'OP', cron: '5,35 9 * * *', timeZone: 'UTC',
        goal: { kind: 'file-mtime', path: goal }, goalDeadlineMin: 20, maxAttempts: 1, backoffSec: [60], cutoverAfter: 2, staleAfterMin: 15 };
      registerTrigger(db, declaration);
      let clock = new Date('2026-11-25T09:05:00Z');
      let recovered = false;
      let retryRecovered = false;
      const WATCH = 'director-catch-watch', HEAL = 'heal-agent';
      const retryGoal = join(seat, 'retry-goal');
      const cards: Array<{ owner: string; body: string }> = [];
      const filed: Array<{ graphId: string; owner: string; cause: string }> = [];
      const deps: TriggerTickDeps = { now: () => clock, vars: { seatState: seat, stateRoot: state },
        runGraph: async (decl, _input, runId) => {
          if (decl.graphId === WATCH || decl.graphId === HEAL) return { status: 'failed', runId, error: 'one case ended the watch' };
          if (decl.graphId === retryGraphId) {
            if (!retryRecovered) return { status: 'failed', runId, error: 'synthetic failure' };
            writeFileSync(retryGoal, 'done'); utimesSync(retryGoal, clock, clock);
            return { status: 'done', runId };
          }
          if (!recovered || decl.graphId === sixHourGraphId) return { status: 'failed', runId, error: 'synthetic failure' };
          writeFileSync(goal, 'done'); utimesSync(goal, clock, clock);
          return { status: 'done', runId };
        },
        postCard: async (owner, body) => { cards.push({ owner, body }); return `card-${cards.length}`; },
        fileFailure: episode => { filed.push(episode); },
        scheduleAction: async () => {},
      };
      await tickTriggers(db, deps);
      clock = new Date('2026-11-25T09:35:00Z'); await tickTriggers(db, deps);
      const open = triggerHealthKpi(db, clock);
      const filedBeforeDeadline = filed.length;
      const healthCards = cards.filter(card => card.body.includes('[trigger-health]'));
      const fireStates = listFires(db, failingGraphId).map(row => row.status);
      clock = new Date('2026-11-25T11:36:00Z'); await tickTriggers(db, deps);
      await tickTriggers(db, deps); // a second overdue tick files nothing more
      const filedOverdue = [...filed];
      const overdue = cards.filter(card => card.owner === 'OP' && card.body.includes('overdue')).length;
      const escalatedAt = db.query<{ escalated_at: string | null }, [string]>(
        'SELECT escalated_at FROM graph_trigger_health WHERE graph_id = ? AND closed_at IS NULL').get(failingGraphId)?.escalated_at;
      const escalatedKpi = triggerHealthKpi(db, clock).escalated;
      recovered = true; clock = new Date('2026-11-26T09:05:00Z'); await tickTriggers(db, deps);
      const closed = triggerHealthKpi(db, clock);
      registerTrigger(db, { ...declaration, graphId: sixHourGraphId, owner: 'SIX-OWNER', cron: '5 12 * * *' });
      clock = new Date('2026-11-26T12:05:00Z'); await tickTriggers(db, deps);
      clock = new Date('2026-11-26T18:04:59Z'); await tickTriggers(db, deps);
      const sixHourCards = () => cards.filter(card => card.body.includes(`[trigger-health] ${sixHourGraphId}`));
      const beforeSixHours = sixHourCards().length;
      clock = new Date('2026-11-26T18:05:00Z'); await tickTriggers(db, deps);
      const atSixHours = sixHourCards().map(card => card.owner).join(',');
      await tickTriggers(db, deps);
      registerTrigger(db, { ...declaration, graphId: normalGraphId, owner: 'NORMAL-OWNER', cron: '5 19 * * *' });
      const kpiBeforeNormal = triggerHealthKpi(db, clock);
      const cardsBeforeNormal = cards.length;
      clock = new Date('2026-11-26T19:05:00Z'); await tickTriggers(db, deps);
      const normalFires = listFires(db, normalGraphId);
      const normalRows = db.query<{ count: number }, [string]>(
        'SELECT COUNT(*) AS count FROM graph_trigger_health WHERE graph_id = ?',
      ).get(normalGraphId)?.count;
      const kpiAfterNormal = triggerHealthKpi(db, clock);
      const sixHourCount = sixHourCards().length;
      const cardsAfterNormal = cards.length;
      // Same-window recovery: the failed window is re-run with retryWindow and succeeds in that window — the episode closes,
      // the KPI drops it, and the 6h «unresolved» notice that was still unsent never goes out.
      registerTrigger(db, { ...declaration, graphId: retryGraphId, owner: 'RETRY-OWNER', cron: '5 20 * * *', goal: { kind: 'file-mtime', path: retryGoal } });
      clock = new Date('2026-11-26T20:05:00Z'); await tickTriggers(db, deps);
      const retryOpened = triggerHealthKpi(db, clock).byOwner['RETRY-OWNER'] === 1;
      const failedWindow = listFires(db, retryGraphId)[0]?.window ?? '';
      retryRecovered = true; clock = new Date('2026-11-26T20:10:00Z');
      const requeued = retryWindow(db, retryGraphId, failedWindow, clock);
      await tickTriggers(db, deps);
      clock = new Date('2026-11-26T20:11:00Z'); await tickTriggers(db, deps); // the non-blocking launch is collected on the next tick
      const retryFires = listFires(db, retryGraphId);
      const retryKpi = triggerHealthKpi(db, clock);
      clock = new Date('2026-11-27T02:06:00Z'); await tickTriggers(db, deps);
      const retryCards = cards.filter(card => card.body.includes(`[trigger-health] ${retryGraphId}`)).length;
      const retryProbe = { retryOpened, requeued, retryFires: retryFires.map(row => [row.window, row.status]), retryKpi: retryKpi.byOwner, retryCards };
      // WATCH-DEAD-IS-REPAIRED-NOW: the loop that frees other loops gets its repair cell with the second exception, not two hours later.
      registerTrigger(db, { ...declaration, graphId: WATCH, owner: 'GUARDIAN', cron: '3,6 6 * * *' });
      const watchFiled = (id = WATCH) => filed.filter(e => e.graphId === id).length;
      clock = new Date('2026-11-27T06:03:00Z'); await tickTriggers(db, deps); await tickTriggers(db, deps);
      const watchOnce = watchFiled();
      clock = new Date('2026-11-27T06:06:00Z'); await tickTriggers(db, deps); await tickTriggers(db, deps);
      const watchTwice = watchFiled();
      // One exception that stays open six hours is told, not repaired at once; the second exception after that notice is.
      registerTrigger(db, { ...declaration, graphId: HEAL, owner: 'GUARDIAN', cron: '3 0,7 * * *' });
      clock = new Date('2026-11-28T00:03:00Z'); await tickTriggers(db, deps);
      clock = new Date('2026-11-28T06:30:00Z'); await tickTriggers(db, deps); await tickTriggers(db, deps);
      const healTold = cards.filter(card => card.body.includes(`[trigger-health] ${HEAL}`)).length, healOnce = watchFiled(HEAL);
      clock = new Date('2026-11-28T07:03:00Z'); await tickTriggers(db, deps); await tickTriggers(db, deps);
      const healTwice = watchFiled(HEAL);
      const checks = {
        watchRepairedNow: watchOnce === 0 && watchTwice === 1 && healTold > 0 && healOnce === 0 && healTwice === 1,
        owner: open.byOwner['SCENE-OWNER'] === 1,
        count: open.exceptions === 1 && open.oldestMinutes === 30 && open.medianCloseMinutes === null,
        recipients: healthCards.map(card => card.owner).join(',') === 'SCENE-OWNER,RUN-DOCTOR,OP',
        evidence: healthCards[0]?.body.includes('synthetic failure') && healthCards[0]?.body.includes('deadline'),
        noTc: !cards.some(card => card.owner === 'TC'),
        overdue: overdue === 1,
        filedOnce: filedBeforeDeadline === 0 && filedOverdue.length === 1 && filedOverdue[0]!.graphId === failingGraphId
          && filedOverdue[0]!.owner === 'SCENE-OWNER' && filedOverdue[0]!.cause.includes('synthetic failure'),
        neverFiledRecovered: !filed.some(e => e.graphId === retryGraphId || e.graphId === normalGraphId),
        escalated: typeof escalatedAt === 'string' && escalatedAt === '2026-11-25T11:36:00.000Z' && escalatedKpi === 1,
        sameWindowRetry: retryOpened && requeued && retryFires.length === 1 && retryFires[0]?.status === 'done'
          && retryKpi.byOwner['RETRY-OWNER'] === undefined && retryCards === 0,
        fired: fireStates.length === 2 && fireStates.every(status => status === 'exception'),
        closed: closed.exceptions === 0 && closed.medianCloseMinutes !== null,
        sixHourBoundary: beforeSixHours === 0 && atSixHours === 'SIX-OWNER,RUN-DOCTOR,OP' && sixHourCount === 3,
        normalPreserved: normalFires.length === 1 && normalFires[0]?.status === 'done' && normalRows === 0
          && cardsAfterNormal === cardsBeforeNormal && kpiAfterNormal.exceptions === kpiBeforeNormal.exceptions
          && JSON.stringify(kpiAfterNormal.byOwner) === JSON.stringify(kpiBeforeNormal.byOwner),
      };
      ctx.recorder.event('trigger-health-owner', { checks, open, closed, cards, retryProbe });
      return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ checks, watch: [watchOnce, watchTwice, healTold, healOnce, healTwice], retryProbe }) };
    } finally { db.close(); resetElanousConfigDir(); }
  },
}];
