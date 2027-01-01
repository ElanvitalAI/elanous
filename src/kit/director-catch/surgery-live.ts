import { loadavg } from 'node:os';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { acquireLockSync } from '../../storage/file-lock.js';
import { listTriggers, openTriggerRegistry, requestFire } from '../../loops/trigger-registry.js';
import { listChecklist, setItem } from '../../release-loop/checklist.js';
import { liveWorkingVersion } from '../../release-loop/working-version.js';
import { register } from '../flow-council/register.js';
import { setOpsValue } from '../ops-values/door.js';
import { opsNumber } from '../ops-values/reader.js';
import { watchHealPolicy } from './heal.js';
import { repairCell, type SurgeryPorts } from './surgery.js';

/** The one open repair goal of a cause: opened, or the one that is open already. */
export const liveRepairGoal = (root: string, by: string) => (cause: string, evidence: string, now: Date): string => {
  const p = watchHealPolicy();
  return liveSurgery(root, p, by).repair(repairCell(cause, by, evidence, [], +now, p.repair_due_h, false), false);
};

/** The live doors, called in this process: a command took over 10 s on a loaded HQ and was killed (12-23: «fail submit» rc 143, nothing done). */
type Limits = { hq_load_max: number; wake_load_max: number; wakes_at_once: number };
export function liveSurgery(root: string, p: Limits, by: string, load = () => loadavg()[0]!): SurgeryPorts & { settled(): Promise<{ key: string; said: string }[]> } {
  const writes: Promise<{ key: string; said: string } | null>[] = [], over = (max: number) => load() > max && `HQ load is over ${max}`;
  return {
    wake(graph, reason, now) {
      const high = over(p.wake_load_max);
      if (high) return high;
      const db = openTriggerRegistry(root);
      try {
        const stage = listTriggers(db).find(r => r.graphId === graph)?.stage;
        if (!stage || stage === 'retired') return 'stopped';
        const awake = db.query<{ n: number }, []>("SELECT count(*) AS n FROM graph_trigger_fires WHERE reason LIKE 'WATCH frees%' AND status IN ('running', 'dispatched', 'retry-wait')").get()!.n;
        if (awake >= p.wakes_at_once) return `${awake} woken loops have not finished`;
        requestFire(db, graph, now, reason); // no new row = this minute already holds one
        return true;
      } finally { db.close(); }
    },
    value(key, to, until, why) {
      const high = over(p.hq_load_max);
      if (high) return high;
      if (opsNumber(key, root) === to) return `already ${to}`;
      writes.push(setOpsValue({ key, value: to, by, why, untilMs: until.getTime() }, { stateRoot: root }).then(r => r.ok ? null : { key, said: String(r.error) }, e => ({ key, said: String(e) })));
      return true;
    },
    repair(cell, urgent) {
      const locks = join(root, 'locks');
      mkdirSync(locks, { recursive: true });
      const release = acquireLockSync(join(locks, 'director-catch-repair.lock'), { breakDeadHolder: true, staleMs: 3_600_000 });
      try {
        const version = liveWorkingVersion().version, prefix = cell.id.replace(/\d+$/, '');
        const open = listChecklist(version).items.find(i => i.id.startsWith(prefix) && /^\d+$/.test(i.id.slice(prefix.length)) && (i.status === 'yellow' || i.status === 'red'));
        if (!open) { register(root, cell); return cell.id; }
        if ((urgent && open.priority !== 'P0') || (cell.disposition === 'block' && open.disposition !== 'block')) {
          setItem(version, open.id, { ...(urgent ? { priority: 'P0' as const } : {}), ...(cell.disposition === 'block' ? { disposition: 'block' as const } : {}) }, 'OP');
        }
        return open.id;
      } finally { release(); }
    },
    settled: async () => (await Promise.all(writes)).filter((e): e is { key: string; said: string } => e !== null),
  };
}
