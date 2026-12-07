import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultConditionProbes, lastOccurrence } from '../../../loops/trigger-conditions.js';
import { expandTemplate, goalHolds, listFires, openTriggerRegistry, readTriggerDecl, registerTrigger,
  tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { markSwept } from '../../../resource-ledger/world-cli.js';
import { runSweep, type ProbeOutcome } from '../../../resource-ledger/world-discover.js';
import type { SimWorldScenario } from '../types.js';
import { probeText, simSources, worldLedger } from './world-registry.js';

const repo = resolve(import.meta.dir, '../../../..');
const failedProbe = 'Synthetic host probe exit 1';
const deniedLog = 'EACCES: synthetic graph log path denied';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'WORLD-SWEEP-LIVENESS-RESTORE',
  title: 'Failed sweep and denied retry preserve old proof until the next healthy automatic tick',
  async run(ctx) {
    const decl = readTriggerDecl('graphs/triggers/world-sweep.yaml', repo);
    const absent = readTriggerDecl('graphs/triggers/host-liveness-absent.yaml', repo).condition?.predicate;
    if (absent?.kind !== 'absent') return { ok: false, diff: 'Missing host-liveness absence predicate' };
    const root = ctx.universeRoot;
    const vars = { stateRoot: root, seatState: root };
    const host = `fixture-${ctx.seed}`;
    const db = openTriggerRegistry(root);
    const at = (minute: number, second = 0) => new Date(Date.UTC(2026, 0, 1, 0, minute, second));
    let now = at(7);
    const path = expandTemplate(decl.goal.path, vars, now.toISOString());
    let runnerRestored = false;
    let recoveryCount = 0;
    const deps: TriggerTickDeps = {
      vars, now: () => now,
      runGraph: async (_row, _input, runId) => {
        const failure = runnerRestored || now < at(22) ? undefined : now.getTime() === at(22).getTime() ? 'probe' : 'log';
        if (failure === 'log') throw new Error(deniedLog);
        const probe: ProbeOutcome = failure === 'probe'
          ? { ok: false, stdout: '', error: failedProbe }
          : { ok: true, stdout: probeText([]), error: null };
        markSwept({ ...runSweep(simSources({ [host]: probe }, { localHost: host }), now, { path: worldLedger(ctx) }), seeded: 0 },
          now, { root, requiredHost: host });
        return { status: 'done', runId };
      },
      postCard: async () => 'synthetic-owner-card',
      scheduleAction: async () => { throw new Error('Unexpected schedule mutation'); },
    };
    const tick = () => tickTriggers(db, deps, { only: decl.graphId });
    const occurrence = () => lastOccurrence(absent.source, defaultConditionProbes(), p => expandTemplate(p, vars, now.toISOString()));
    const observedAt = async () => { const result = await occurrence(); return 'at' in result ? result.at : null; };
    const fail = (diff: string) => ({ ok: false as const, diff });
    try {
      registerTrigger(db, decl, { now });
      await tick();
      const before = readFileSync(path, 'utf8');
      const oldAt = JSON.parse(before).at;
      now = at(22);
      await tick();
      const failure = listFires(db, decl.graphId).find(row => row.window === at(22).toISOString());
      utimesSync(path, now, now);
      if (failure?.status !== 'retry-wait' || !failure.error?.includes(failedProbe)
        || goalHolds(decl, now.toISOString(), vars).ok || readFileSync(path, 'utf8') !== before
        || await observedAt() !== Date.parse(oldAt)) return fail('Failed probe appeared fresh or lost its cause');
      ctx.recorder.event('world-sweep-probe-failed', { synthetic: true, failure, oldAt });

      now = at(24, 1);
      await tick();
      const denied = listFires(db, decl.graphId).find(row => row.window === at(22).toISOString());
      if (denied?.status !== 'exception' || !denied.error?.includes(deniedLog) || readFileSync(path, 'utf8') !== before)
        return fail('Denied log path appeared successful or lost its cause');
      ctx.recorder.event('world-sweep-log-denied', { synthetic: true, denied });

      writeFileSync(path, '{broken JSON');
      if (goalHolds(decl, at(22).toISOString(), vars).ok || !('unknown' in await occurrence()))
        return fail('Malformed JSON appeared fresh');
      writeFileSync(path, JSON.stringify({ ...JSON.parse(before), at: now.toISOString(), scopes: [] }));
      if (goalHolds(decl, at(22).toISOString(), vars).ok || !('unknown' in await occurrence()))
        return fail('Hostless JSON appeared fresh');

      // Restore the fixture's authorized runner once. The shipped cron dispatches the next run.
      runnerRestored = true;
      recoveryCount++;
      ctx.recorder.event('world-sweep-runner-restored', { synthetic: true, recoveryCount });
      now = at(37);
      const window = now.toISOString();
      await tick();
      now = at(37, 1);
      await tick();
      const fire = listFires(db, decl.graphId).find(row => row.window === window);
      const raw = readFileSync(path, 'utf8');
      const result = JSON.parse(raw);
      ctx.recorder.event('world-sweep-proof', { fire, result, recoveryCount });
      if (fire?.status !== 'done' || fire.stage !== 'live' || fire.attempt !== 1
        || recoveryCount !== 1 || !(Date.parse(result.at) > Date.parse(oldAt)) || result.at !== at(37).toISOString()
        || !result.scopes.some((row: { scope: string; ok: boolean; error: unknown }) => row.scope === host && row.ok && row.error === null)
        || await observedAt() !== Date.parse(result.at)) return fail('Missing healthy proof from next automatic tick');
      return { ok: true };
    } finally {
      db.close();
    }
  },
}];
