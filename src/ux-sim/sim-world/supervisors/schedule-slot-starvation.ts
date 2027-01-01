import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, setTriggerStage, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const urgent = ['spot-checkpoint', 'guardian-spot-watch', 'res-burst-lease', 'guardian-vm-autoscale', 'hq-standby', 'cron-hq-survival-backup-ready-b71b', 'pregate-receipt-collect'];
const minute = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCHEDULE-SLOT-STARVATION',
  title: 'Urgent jobs run within ten minutes without increasing ordinary lateness',
  async run(ctx) {
    async function exercise(enabled: boolean, traffic: boolean) {
      const root = mkdtempSync(join(ctx.universeRoot, 'schedule-slots-'));
      const db = openTriggerRegistry(root);
      let now = new Date('2026-12-22T04:31:00Z');
      const start = now.getTime();
      let pid = 1000;
      const until = new Map<number, number>();
      const launches = new Map<string, number[]>(urgent.map(id => [id, []]));
      const deps = tickDeps({ now: () => now, hqGate: null, isolate: null, postCard: async () => 'sent', launcher: {
        root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined, perGraphRange: undefined }, load: () => ({ load1: 90, ncpu: 18 }),
        alive: (p: number) => (until.get(p) ?? 0) > now.getTime(), stop: () => 'stopped',
        async start(row) {
          const p = ++pid;
          until.set(p, now.getTime() + (urgent.includes(row.graphId) ? 30_000 : 5 * 60 * minute));
          launches.get(row.graphId)?.push(now.getTime());
          return { pid: p, pidStartedAt: now.toISOString() };
        },
      } }, repo, root);
      deps.vars.seatState = root;
      deps.tickShort = undefined;
      deps.tickThink = undefined;
      if (!enabled) {
        const stages = new Map(deps.tickStages);
        for (const id of urgent) stages.delete(id);
        deps.tickStages = stages;
      }
      const decl = readTriggerDecl('graphs/triggers/pr-triage.yaml', repo);
      const register = (id: string) => {
        registerTrigger(db, { ...decl, graphId: id }, { now, packageRoot: repo });
        setTriggerStage(db, id, 'live', now);
      };
      const fire = async (id: string) => {
        requestFire(db, id, now);
        return tickTriggers(db, deps, { only: id });
      };
      try {
        for (let i = 0; i < 24; i++) {
          const id = `ordinary-holder-${i}`;
          register(id);
          if (!(await fire(id)).some(e => e.event === 'launched')) break;
          if (i === 23) throw new Error('ordinary queue failed to saturate');
        }
        const reservation = 'ordinary-reservation';
        register(reservation);
        for (const id of urgent) register(id);
        let reservationLaunchedAt: number | undefined;
        for (let t = 0; t < 240; t++) {
          now = new Date(start + t * minute);
          if (traffic) {
            await fire(urgent[t % 7]!);
            if (enabled && t === 0 && (await fire('guardian-spot-watch')).some(e => e.event === 'launched'))
              throw new Error('occupied urgent slot admitted a second job');
          }
          if (t === 0 || t === 181 || t === 239) {
            const events = await fire(reservation);
            if (events.some(e => e.event === 'launched')) reservationLaunchedAt ??= now.getTime();
          }
        }
        const intervals = [...launches.values()].flatMap(times => times.slice(1).map((t, i) => (t - times[i]!) / minute)).sort((a, b) => a - b);
        const median = intervals.length ? intervals[Math.floor(intervals.length / 2)] : null;
        const medians = [...launches.values()].map(times => {
          const gaps = times.slice(1).map((t, i) => (t - times[i]!) / minute).sort((a, b) => a - b);
          return gaps.length ? gaps[Math.floor(gaps.length / 2)]! : null;
        });
        const late = reservationLaunchedAt === undefined || reservationLaunchedAt - start > 180 * minute ? 1 : 0;
        return { median, medians, late, counts: [...launches.values()].map(times => times.length), intervals: intervals.length };
      } finally { db.close(); }
    }
    const baseline = await exercise(true, false);
    const actual = await exercise(true, true);
    const disabled = await exercise(false, true);
    ctx.recorder.event('schedule.four-hours', { baseline, actual, disabled });
    if (actual.counts.some(n => n < 2) || actual.medians.some(n => n === null || n > 10) || actual.median === null || actual.median > 10)
      return simWorldFailure('urgent median interval exceeds 10 minutes or a job has fewer than two launches');
    if (actual.late > baseline.late) return simWorldFailure('ordinary reservations over three hours late increased');
    if (disabled.counts.every(n => n >= 2) && disabled.median !== null && disabled.median <= 10 && disabled.late <= baseline.late)
      return simWorldFailure(`disabling the urgent share did not fail the proof: ${JSON.stringify({ baseline, actual, disabled })}`);
    return { ok: true };
  },
}];
