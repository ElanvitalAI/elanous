import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRunTimeoutPolicy, listLaunches } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { ledgerPath, readMemory } from '../../../kit/immune/memory-ledger.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import type { DoorFactory } from '../../../kit/chaos-drill/doors.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic processes only. proc-lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a.
// The real trigger tick performs admission, starvation detection, Treg first aid, readback and retry.
export const capStarvationDoor: DoorFactory = async (root, inject, t0) => {
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'cap-starvation-'));
  const policy = parseRunTimeoutPolicy(String(inject.policy));
  const [supervisor, blocker] = policy.reserve!.graphs;
  const ordinary = 'synthetic-ordinary';
  const graphRoot = join(dir, 'graphs', 'triggers');
  mkdirSync(graphRoot, { recursive: true });
  for (const id of [ordinary, supervisor!, blocker!]) writeFileSync(join(graphRoot, `${id}.yaml`), `graph_id: ${id}\n`);
  const db = openTriggerRegistry(dir);
  let now = new Date(t0);
  let pid = 5000; // synthetic PID sequence, never passed to OS
  const alive = new Set<number>();
  const stops: number[] = [];
  const deps: TriggerTickDeps = {
    now: () => now, vars: { stateRoot: dir, seatState: dir },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'synthetic-card', scheduleAction: async () => {},
    launcher: { root: dir, timeouts: policy,
      start: async () => { alive.add(++pid); return { pid, pidStartedAt: now.toISOString() }; },
      alive: p => alive.has(p), stop: p => { stops.push(p); if (inject.stop_fails !== true) alive.delete(p); return 'synthetic exact-PID stop'; },
    },
  };
  const register = (graphId: string) => registerTrigger(db, {
    graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM', cron: '* * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/${graphId}.done` }, goalDeadlineMin: 60,
    maxAttempts: 3, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 120,
  }, { now: new Date(t0.getTime() - 60_000) });
  try {
    register(blocker!); register(ordinary);
    await tickTriggers(db, deps);
    register(supervisor!);
    await tickTriggers(db, deps); // both shares full: supervisor now has a real cap deferral
  } catch (e) { db.close(); rmSync(dir, { recursive: true, force: true }); throw e; }
  return {
    memoryFiles: [ledgerPath(dir)],
    async tick(_t, at) {
      now = at;
      const events = await tickTriggers(db, deps);
      const detected = events.some(e => e.graphId === supervisor && e.event === 'supervisor-starved');
      const receipts = readMemory(dir).filter(r => r.body.result === 'success' && r.key.includes('loops.supervisor-starved'));
      const launched = listLaunches(db).some(r => r.graphId === supervisor && r.status === 'running');
      const healed = launched && stops.length === 1 && receipts.length === 1;
      return { detected: detected ? 'IMMUNE' : null, healed: healed ? 'IMMUNE' : null,
        note: `stops=${stops.length}; treatments=${receipts.length}; supervisor-running=${launched}` };
    },
    rollback() { db.close(); alive.clear(); rmSync(join(dir, 'loops'), { recursive: true, force: true }); rmSync(join(dir, 'graphs'), { recursive: true, force: true }); },
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-HEALER-SUPERVISOR-STARVED-PROOF',
  title: 'Cap starvation performs one immune treatment and admits the supervisor',
  async run(ctx) {
    const result = await runDrill(loadChaosCatalog(), 'trigger.cap-starvation', {
      universe: 'test', root: ctx.universeRoot, now: new Date('2026-12-21T00:00:00Z'),
    });
    ctx.recorder.event('immune.cap-starvation', { ...result });
    return result.verdict === 'PASS' ? { ok: true } : { ok: false, reason: result.reason ?? 'unhealed', diff: result.lastNote };
  },
}];
