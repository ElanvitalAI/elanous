// One racer of supervisors/FAILURE-GOAL-QUEUE: takes the conductor's lock through its own door, adds one to the ledger, and says how often.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withConductorLock } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, releaseLock, takeLock, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

const [role, dir] = process.argv.slice(2) as [string, string];
const book = join(dir, 'ledger.json'), policy = loadFleetConductorPolicy(), runId = `${role}-${process.pid}`;
const end = Date.now() + 1500; // 출처: long enough for hundreds of tries by each racer
let wrote = 0;
while (Date.now() < end) {
  const now = new Date();
  if (role === 'inbox') {
    if (withConductorLock(dir, runId, now, policy.lock.staleMin, l => { l.writes = Number(l.writes ?? 0) + 1; }).ok) wrote++;
  } else {
    const d = { dir, runId, now, policy, ports: {} as ConductorPorts } as ConductorDeps;
    if (!takeLock(d).ok) continue;
    let l: { writes?: number } = {};
    try { l = JSON.parse(readFileSync(book, 'utf8')); } catch { /* the first write */ }
    writeFileSync(book, JSON.stringify({ ...l, writes: (l.writes ?? 0) + 1 }));
    releaseLock(d);
    wrote++;
  }
}
console.log(wrote);
