import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { meterOnce } from '../../../kit/stage-meter/node.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function saturatedMeter(root: string) {
  const repo = resolve(import.meta.dir, '../../../..');
  const now = new Date('2026-12-21T07:30:00Z');
  const stale = new Date('2026-12-21T07:02:28.487Z');
  const stamp = join(root, 'stage-meter/last-tick.json');
  mkdirSync(join(root, 'stage-meter'), { recursive: true });
  writeFileSync(stamp, JSON.stringify({ at: stale }));
  utimesSync(stamp, stale, stale);
  const previousMtime = statSync(stamp).mtimeMs;
  const db = openTriggerRegistry(root);
  try {
    const decl = readTriggerDecl('graphs/triggers/stage-meter.yaml', repo);
    const starts: string[] = [];
    const deps = tickDeps({ now: () => now, isolate: null, hqGate: null, postCard: async () => 'card',
      launcher: {
        root: repo, timeouts: { ...loadRunTimeoutPolicy(), hqMax: 1, reserve: undefined, startRate: undefined },
        alive: () => true, stop: () => 'stopped',
        async start(row) {
          if (row.graphId === decl.graphId) await meterOnce(root, now.getTime(), {
            observe: async (_, at) => ({ at, metrics: { lands_per_hour: 7 }, throughputAt: null,
              risk: { schema: 'test', at: now.toISOString(), phase: 'test', sources: {} }, overloadedHosts: [] }),
          });
          return { pid: 1000 + starts.push(row.graphId), pidStartedAt: now.toISOString() };
        },
      } }, repo, root);
    deps.vars.seatState = root;
    // Unknown ordinary jobs now enter the short lane; saturate that lane rather than the old HQ pool.
    if (deps.tickShort) deps.tickShort = { ...deps.tickShort, max: 1, busyMax: 1 };
    async function fire(graphId: string) {
      registerTrigger(db, { ...decl, graphId }, { now, packageRoot: repo });
      requestFire(db, graphId, now);
      return tickTriggers(db, deps, { only: graphId });
    }
    const holder = await fire('ordinary-holder');
    const control = await fire('ordinary-overflow');
    const meter = await fire('stage-meter');
    return {
      starts, occupied: holder.some(e => e.event === 'launched'),
      capped: control.some(e => e.event === 'deferred' && e.detail?.includes('short_share: 1/1')),
      launched: meter.some(e => e.event === 'launched'),
      refreshed: statSync(stamp).mtimeMs !== previousMtime,
      stamp: JSON.parse(readFileSync(stamp, 'utf8')),
    };
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-67CD20316B0A2508C7EA-12',
  title: 'Stage meter refreshes a stale tick under ordinary launch saturation',
  async run(ctx) {
    const result = await saturatedMeter(ctx.universeRoot);
    ctx.recorder.event('meter-admission', result);
    if (result.starts.join(',') !== 'ordinary-holder,stage-meter' || !result.occupied || !result.capped || !result.launched || !result.refreshed ||
        result.stamp.at !== '2026-12-21T07:30:00.000Z' || result.stamp.metrics !== 1)
      return simWorldFailure(`Meter expected starts=ordinary-holder,stage-meter, occupied=capped=launched=refreshed=true, at=2026-12-21T07:30:00.000Z, metrics=1; observed ${JSON.stringify(result)}.`);
    return { ok: true };
  },
}];
